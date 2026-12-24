import { expect, it } from 'vitest'
import { database, ids, seed, scope, external } from '../fixtures/payments.ts'
import { registerSource } from '../../src/sources/registry.ts'
import { query } from '../../src/retrieval/service.ts'
import { stale } from '../../src/context/freshness.ts'

const db = database()
const actor = { tenantId: ids.t1, actorId: ids.a, admin: false }
it('enforces age at the boundary, including future observations', () => {
  const now = Date.now()
  const source = {
    source_id: ids.cn,
    epoch: '1',
    published_revision: '1',
    enrichment_revision: '0',
    coverage: 'complete' as const,
    covered_through: new Date(now - 1000).toISOString(),
  }
  expect(stale(source, 1, now)).toBe(false)
  expect(stale(source, 1, now + 1)).toBe(true)
  expect(stale(source, 1, now - 1001)).toBe(true)
  expect(stale({ ...source, coverage: 'partial' }, 10, now)).toBe(true)
})
it('checks coverage per partition, coalesces permitted refresh and refuses unverifiable cached data', async () => {
  const q = db()
  await seed(q)
  const source_id = await registerSource(q, {
    ...external,
    selection: [...external.selection, { partition: 'task', fields: ['title'] }],
  })
  const params = [ids.t1, source_id]
  await q.query('reset role')
  await q.query("update lake.connections set state='verified',probe_hash='test'")
  await q.query("update lake.sources set status='active'")
  await q.query('insert into lake.source_grants values($1,$2,$3,$4)', [
    ids.t1,
    ids.payments,
    source_id,
    ids.a,
  ])
  await q.query("insert into lake.actions values($1,$2,$3,$4,'sync')", [
    ids.t1,
    ids.payments,
    source_id,
    ids.a,
  ])
  await q.query('insert into lake.publications values($1,$2,1,1,null)', params)
  await q.query('insert into lake.heads values($1,$2,1,1)', params)
  await q.query("insert into lake.outbox values($1,$2,1,1,'a','[]')", params)
  await q.query(
    `insert into lake.streams(tenant_id,source_id,epoch,connection_id,config_version,probe_hash,fingerprint,
 approved_by,interval_ms,next_due,reconcile_at,finished,stage,fault) values ($1,$2,1,$3,1,'test','test',$4,60000,0,0,1,'complete','network')`,
    [...params, ids.cn, ids.a],
  )
  await q.query(
    `insert into lake.sync_parts(tenant_id,source_id,epoch,partition,fingerprint,coverage,success_ms)
 values ($1,$2,1,'incident','test','complete',$3),($1,$2,1,'task','test','partial',null)`,
    [...params, Date.now()],
  )
  async function read(freshness: object) {
    await scope(q)
    await q.query('set local role lake_control')
    return query(q, actor, '/contexts/resolve', {
      workspace_id: ids.payments,
      include_personal: false,
      sources: [{ source_id, mode: 'latest' }],
      freshness,
    })
  }
  const cached = { mode: 'cached' }
  const bounded = { mode: 'bounded', max_age_seconds: 60 }
  expect(await read(cached)).toMatchObject({
    sources: [{ coverage: 'partial', covered_through: null }],
    warnings: [{ code: 'PARTIAL_COVERAGE' }],
  })
  await expect(read(bounded)).rejects.toThrow('FRESHNESS_UNMET')
  await expect(read(bounded)).rejects.toThrow('FRESHNESS_UNMET')
  expect((await q.query('select received::text from lake.streams')).rows).toEqual([{ received: '2' }])
  await q.query('reset role')
  await q.query("update lake.sync_parts set coverage='complete',success_ms=$1 where partition='task'", [
    Date.now() - 120000,
  ])
  await expect(read(bounded)).rejects.toThrow('FRESHNESS_UNMET')
  expect(await read(cached)).toMatchObject({ warnings: [{ code: 'SOURCE_UNAVAILABLE' }] })
  await expect(read({ mode: 'verify_source', partitions: ['incident'] })).rejects.toThrow(
    'UNSUPPORTED_CAPABILITY',
  )
  await q.query('reset role')
  await q.query('update lake.sync_parts set success_ms=$1', [Date.now()])
  expect(await read(bounded)).toMatchObject({ sources: [{ coverage: 'complete' }] })
  await q.query('update lake.connections set verified_until=now()')
  await expect(read(cached)).rejects.toThrow('AUTHZ_UNAVAILABLE')
})
