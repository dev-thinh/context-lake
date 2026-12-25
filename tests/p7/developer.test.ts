import { expect, it } from 'vitest'
import { database, ids, scope } from '../fixtures/payments.ts'
import { fixture } from '../p5/fixture.ts'
import { acceptDecision } from '../../src/connectors/servicenow/decisions.ts'
import { query } from '../../src/retrieval/service.ts'
import { rpc } from '../../src/mcp/tools.ts'
import { contract, validateResponse } from '../../src/http/validate.ts'

const db = database()
it('checks instance decisions on pins, hides unapproved fields and separates updates from impact', async () => {
  const q = db()
  const { write, s } = await fixture(q)
  await write([{ id: 'x', title: 'first', script: 'privateScript' }])
  await write([
    { id: 'x', title: 'last', script: 'privateScript' },
    { id: 'acl', title: 'hiddenACL' },
  ])
  await q.query('reset role')
  await q.query(
    "update lake.sources set provider='servicenow',external_container_id='DEV' where source_id=$1",
    [s.sourceId],
  )
  await q.query("insert into lake.source_connections values($1,$2,$3,'servicenow',$4,'DEV')", [
    ids.t1,
    s.sourceId,
    ids.cn,
    ids.domain,
  ])
  await q.query("update lake.connections set state='verified',probe_hash='test'")
  await q.query(
    `insert into lake.streams(tenant_id,source_id,epoch,connection_id,config_version,probe_hash,fingerprint,
    approved_by,interval_ms,next_due,reconcile_at,finished,stage) values ($1,$2,1,$3,1,'test','test',$4,60000,0,0,1,'complete')`,
    [ids.t1, s.sourceId, ids.cn, ids.a],
  )
  await q.query(
    `insert into lake.sync_parts(tenant_id,source_id,epoch,partition,fingerprint,coverage,success_ms)
    values ($1,$2,1,'incident','test','complete',$3)`,
    [ids.t1, s.sourceId, Date.now()],
  )
  const resource_id = String(
    (await q.query("select resource_id from lake.resources where external_id='x'")).rows[0].resource_id,
  )
  const ctx = {
    workspace_id: ids.payments,
    include_personal: true,
    sources: [{ source_id: s.sourceId, mode: 'latest' }],
    freshness: { mode: 'cached' },
  }
  const as = async (actorId: string) => {
    await scope(q, ids.t1, actorId)
    await q.query('set local role lake_control')
    return (route: string, body: Record<string, unknown>) =>
      query(q, { actorId, tenantId: ids.t1, admin: false }, route, body)
  }
  const records = (
    await q.query<{ version_id: string }>(
      'select version_id from lake.resource_versions where resource_id=$1',
      [resource_id],
    )
  ).rows.map(({ version_id }) => ({
    resource_id,
    version_id,
    fields: ['title'],
    history: true,
    compare: true,
  }))
  const decision = {
    tenant_id: ids.t1,
    source_id: s.sourceId,
    epoch: '1',
    config_version: '1',
    connection_id: ids.cn,
    actor_id: ids.a,
    sys_id: 'a'.repeat(32),
    verified_at: new Date(Date.now() - 60000).toISOString(),
    valid_until: new Date(Date.now() + 3600000).toISOString(),
    records,
  }
  const eligible = async (actor: string) => {
    await scope(q, ids.t1, actor)
    const result = await q.query('select lake.has_developer_decision($1,1) as ok', [s.sourceId])
    await q.query('reset role')
    return result.rows[0].ok
  }
  expect(await eligible(ids.a)).toBe(false)
  await expect(acceptDecision(q, { ...decision, connection_id: ids.cn2 })).rejects.toThrow(
    'AUTHZ_UNAVAILABLE',
  )
  await acceptDecision(q, {
    ...decision,
    updates: [{ resource_id, update_set: ids.cn2, captured: '1', baseline: null, preference: 'compact' }],
  })
  await expect(acceptDecision(q, decision)).rejects.toThrow('VERSION_CONFLICT')
  expect(await eligible(ids.a)).toBe(true)
  expect(await eligible(ids.b)).toBe(false)
  const unlinked = await as(ids.b)
  await expect(unlinked('/contexts/resolve', ctx)).rejects.toThrow('AUTHZ_UNAVAILABLE')
  await q.query('reset role')
  await acceptDecision(q, { ...decision, actor_id: ids.b, sys_id: 'b'.repeat(32) })
  const a = await as(ids.a)
  const { snapshot_id } = (await a('/contexts/resolve', ctx)) as { snapshot_id: string }
  const target = { snapshot_id, resource_id, source_id: s.sourceId }
  const work = await a('/developer-context', target)
  expect(work).toMatchObject({
    updates: [{ baseline: null, changes: [{ field: 'title', before: 'first', after: 'last' }] }],
  })
  expect(JSON.stringify(work)).not.toContain('privateScript')
  const args = { snapshot_id, resource_id, change_type: 'type' }
  const visible = await a('/impact', args)
  validateResponse(contract('POST', '/impact'), 200, visible)
  expect(visible).toMatchObject({
    assessment: { conclusion: 'VISIBLE_ONLY', risk: 'unknown', confidence: 'unknown' },
  })
  const tool = await rpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'lake_impact', arguments: args } },
    a,
  )
  expect(tool).toMatchObject({ result: { structuredContent: visible } })
  expect(JSON.stringify(tool)).not.toContain('hiddenACL')
  await q.query('reset role')
  await q.query(
    `insert into lake.impact_disclosures select tenant_id,source_id,epoch,actor_id,decision_id,resource_id,version_id,
    'type','REVIEW_REQUIRED',$1,now()+interval '1 hour' from lake.developer_fields where actor_id=$2`,
    [ids.b, ids.a],
  )
  await as(ids.a)
  expect(await a('/impact', args)).toEqual(visible)
  try {
    process.env.LAKE_APPROVED_IMPACT = 'true'
    expect(await a('/impact', args)).toMatchObject({ assessment: { conclusion: 'REVIEW_REQUIRED' } })
    await q.query('reset role')
    await q.query("update lake.impact_disclosures set conclusion='CHECK_WRITE'")
    await as(ids.a)
    expect(await a('/impact', args)).toMatchObject({ assessment: { conclusion: 'CHECK_WRITE' } })
    for (let i = 0; i < 8; i++) await a('/impact', args)
    expect(await a('/impact', args)).toEqual(visible)
  } finally {
    delete process.env.LAKE_APPROVED_IMPACT
  }
  const b = await as(ids.b)
  const other = (await b('/contexts/resolve', ctx)) as { snapshot_id: string }
  expect(await b('/developer-context', { ...target, snapshot_id: other.snapshot_id })).toMatchObject({
    updates: [],
  })
  await expect(b('/inspect', { snapshot_id, resource_ids: [resource_id] })).rejects.toThrow(
    'SNAPSHOT_EXPIRED',
  )
  await q.query('reset role')
  await q.query(
    "update lake.developer_access set verified_at=now()-interval '2 hours',valid_until=now()-interval '1 hour' where actor_id=$1",
    [ids.a],
  )
  await as(ids.a)
  await expect(a('/impact', args)).rejects.toThrow('AUTHZ_UNAVAILABLE')
  await as(ids.b)
  expect(await b('/overview', { snapshot_id: other.snapshot_id })).toMatchObject({ items: [{ count: 1 }] })

  // Shared Graph is independent of per-user PDI bindings. Source validity is still enforced.
  await q.query("set local lake.shared_read='on'")
  await q.query("set local lake.developer='strict'")
  const outsider = await as(ids.c)
  const shared = await outsider('/contexts/resolve', ctx) as { snapshot_id: string }
  expect(await outsider('/overview', shared)).toMatchObject({ items: [{ count: 2 }] })
  await q.query('reset role')
  await q.query("update lake.connections set verified_until=now()-interval '1 minute' where connection_id=$1",[ids.cn])
  await as(ids.c)
  await expect(outsider('/overview', shared)).rejects.toThrow('AUTHZ_UNAVAILABLE')
})
