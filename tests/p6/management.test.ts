import { afterEach, expect, it, vi } from 'vitest'
import { database, ids, seed, scope } from '../fixtures/payments.ts'
import { provider, pins } from '../fixtures/provider.ts'
import { fakeClock } from '../fixtures/fake-clock.ts'
import { ConnectorRegistry } from '../../src/connectors/registry.ts'
import { probeNext } from '../../src/connections/discover.ts'
import { management } from '../../src/http/management.ts'
import { contract, validateResponse, validateRequest } from '../../src/http/validate.ts'

const databaseFixture = database()
afterEach(() => vi.unstubAllEnvs())
async function fixture() {
  const db = databaseFixture()
  await seed(db)
  await db.query('reset role')
  await db.query('update lake.principals set administrator=true where principal_id=$1', [ids.a])
  const origins = new Map([['https://dev.example.org', 'container']])
  vi.stubEnv('CONNECTION_ORIGINS', JSON.stringify(Object.fromEntries(origins)))
  const api =
    (actorId: string) =>
    async (method: string, path: string, body = {}, etag?: string) => {
      await scope(db, ids.t1, actorId)
      await db.query('set local role lake_control')
      const headers = { 'idempotency-key': 'test', 'if-match': etag }
      const url = new URL(path, 'https://test.example.org')
      const op = contract(method, url.pathname)
      validateRequest(op, body, headers, url.searchParams)
      const result = (await management(
        db,
        { tenantId: ids.t1, actorId, admin: actorId === ids.a },
        method,
        path,
        body,
        headers,
      )) as Record<string, any>
      const data = result?.data ?? result
      if (data) {
        const status =
          path === '/sources' && method === 'POST' && !data.reused
            ? 202
            : Number(Object.keys(op.responses)[0])
        validateResponse(op, status, JSON.parse(JSON.stringify(data)))
      }
      return data
    }
  const admin = api(ids.a),
    user = api(ids.b)
  const probe = async () => {
    await scope(db)
    return probeNext(db, {
      clock: fakeClock(),
      origins,
      catalog: ['incident', 'denied'].map((partition) => ({
        partition,
        fields: ['title'],
        kind: 'ticket',
        filters: [],
      })),
      async open({ ref }) {
        if (ref.endsWith('bad')) throw Error('hidden_secret')
        return new ConnectorRegistry().register(
          provider({
            provider: 'servicenow',
            async *discover() {
              yield { partition: 'incident', fields: ['title'], status: 'available' }
              yield { partition: 'denied', fields: [], status: 'blocked' }
            },
          }),
          pins,
        )
      },
    })
  }
  const connect = async (ref = 'one') => {
    const data = await admin('POST', '/connections', {
      name: 'DEV',
      provider: 'servicenow',
      base_url: 'https://dev.example.org',
      access_domain_id: ids.domain,
      auth_type: 'oauth_client_credentials',
      secret_ref: 'vault://' + ids.t1 + '/' + ref,
    })
    expect(JSON.stringify(data)).not.toContain('vault')
    const path = '/connections/' + data.connection_id
    await admin('POST', path + '/test')
    await probe()
    return path
  }
  const create = async () => {
    const path = await connect()
    const { connection_id, status } = await admin('GET', path)
    expect(status).toBe('verified')
    const { discovery_id } = await admin('POST', path + '/discover')
    await probe()
    const record = await admin('GET', '/discoveries/' + discovery_id)
    expect(record.partitions[1]).toMatchObject({ status: 'blocked', fields: [] })
    const body = {
      connection_id,
      discovery_id,
      workspace_id: ids.payments,
      name: 'DEV',
      selection: [{ partition: 'incident', fields: ['title'] }],
      sync_policy: { interval_seconds: 600, reconcile_seconds: 86400 },
      embedding_policy: { mode: 'off' },
    }
    return { path, body, ...(await admin('POST', '/sources', body)) }
  }
  return { db, admin, user, create, connect }
}

it('limits workspace administration and rejects stale member edits and forged cursors', async () => {
  const { admin, user } = await fixture()
  const workspace = await admin('POST', '/workspaces', { name: 'New' })
  const path = '/workspaces/' + workspace.workspace_id + '/members'
  const member = await admin('POST', path, { principal_id: ids.b, role: 'member' })
  await admin('PATCH', path + '/' + ids.b, { role: 'manager' }, member.etag)
  await expect(admin('DELETE', path + '/' + ids.b, {}, member.etag)).rejects.toThrow('stale')
  await expect(user('GET', '/audit')).rejects.toThrow('forbidden')
  const { next_cursor } = await admin('GET', '/workspaces?limit=1')
  await admin('GET', '/workspaces?limit=1&cursor=' + next_cursor)
  await expect(user('GET', '/workspaces?limit=1&cursor=' + next_cursor)).rejects.toThrow()
  await admin('GET', '/principals')
  await admin('GET', '/audit')
})

it('discovers bounded metadata, reuses an approved source and fences stale versions after rotation', async () => {
  const { admin, create, connect } = await fixture()
  expect((await admin('GET', '/connections')).items).toHaveLength(0)
  const bad = await connect('bad')
  expect((await admin('GET', bad)).status).toBe('error')
  const { path, source_id, operation_id, body } = await create()
  expect(await admin('POST', '/sources', body)).toEqual({ source_id, reused: true })
  const source = '/sources/' + source_id
  const state = await admin('GET', source + '/status')
  expect(state.published_revision).toBe('0')
  expect((await admin('GET', '/operations/' + operation_id)).state).toBe('queued')
  await admin('PATCH', path, { secret_ref: 'vault://' + ids.t1 + '/new' }, '1')
  expect((await admin('GET', '/operations/' + operation_id)).state).toBe('cancelled')
  await expect(admin('POST', '/sources', body)).rejects.toThrow()
  await expect(admin('DELETE', path, {}, '1')).rejects.toThrow('stale')
  await admin('DELETE', path, {}, '2')
})
it('requires sync grants for jobs, rechecks revocation and protects shared mounts', async () => {
  const { admin, user, create } = await fixture()
  const { source_id, operation_id } = await create()
  const src = '/sources/' + source_id
  const op = '/operations/' + operation_id
  expect((await user('GET', '/sources')).items).toHaveLength(0)
  const grant = { scope_type: 'source', scope_id: source_id, workspace_id: ids.payments, principal_id: ids.b }
  await admin('POST', '/grants', { ...grant, action: 'read' })
  expect((await user('GET', '/sources?workspace_id=' + ids.payments)).items).toHaveLength(1)
  await expect(user('GET', src + '/runs')).rejects.toThrow()
  const sync = await admin('POST', '/grants', { ...grant, action: 'sync' })
  expect((await user('GET', '/grants')).items).toHaveLength(2)
  await user('POST', op + '/cancel', { reason: 'stop' })
  const retried = await user('POST', op + '/retry', { reason: 'restart' })
  await user('GET', src + '/runs')
  await user('POST', src + '/refresh', { partitions: ['incident'], reason: 'check' })
  await expect(user('POST', src + '/refresh', { resource_ids: [ids.c], reason: 'unknown' })).rejects.toThrow(
    'forbidden',
  )
  await admin('DELETE', '/grants/' + sync.grant_id, {}, sync.etag)
  expect(await user('GET', '/operations/' + retried.operation_id)).toBeUndefined()
  await expect(user('POST', src + '/sync', { mode: 'full' })).rejects.toThrow()
  const { etag } = await admin('GET', src + '/status')
  await admin('PATCH', src, { status: 'paused' }, etag)
  const paused = await admin('GET', src + '/status')
  expect(paused.status).toBe('paused')
  const mount = '/workspaces/' + ids.support + '/sources'
  await admin('POST', mount, { workspace_id: ids.support, source_id })
  await expect(admin('DELETE', src, {}, (await admin('GET', src + '/status')).etag)).rejects.toThrow('stale')
  expect((await admin('GET', src + '/deletion-preview')).visible_workspace_ids).toHaveLength(2)
  await expect(admin('DELETE', src, {}, paused.etag)).rejects.toThrow('stale')
  await admin('DELETE', src, {}, (await admin('GET', src + '/status')).etag)
  expect((await admin('GET', '/sources')).items).toHaveLength(0)
})

it('keeps private upload history out of admin listings and excludes failed replacements', async () => {
  const { db, user, admin } = await fixture()
  const doc = ids.cn2
  await scope(db, ids.t1, ids.b)
  await db.query('set local role lake_control')
  await db.query("insert into lake.workspaces values($1,$2,'Personal')", [ids.t1, doc])
  await db.query('insert into lake.memberships values($1,$2,$3)', [ids.t1, doc, ids.b])
  await db.query(
    "insert into lake.documents(tenant_id,document_id,owner_id,title,revision) values($1,$2,$3,'private',1)",
    [ids.t1, doc, ids.b],
  )
  await db.query(
    `insert into lake.uploads(tenant_id,operation_id,document_id,owner_id,request_key,fingerprint,base_revision,filename,title,bytes,state)
 values($1,gen_random_uuid(),$2,$3,'first','one',0,'a.md','private',1,'complete'),
 ($1,gen_random_uuid(),$2,$3,'second','two',1,'b.md','broken',1,'failed')`,
    [ids.t1, doc, ids.b],
  )
  expect((await user('GET', '/documents/' + doc + '/versions')).items).toEqual([
    { document_id: doc, title: 'private', scope: 'personal', version: '1', status: 'published' },
  ])
  await expect(admin('GET', '/documents/' + doc + '/versions')).rejects.toThrow('not_found')
  expect((await admin('GET', '/workspaces')).items).toHaveLength(2)
  await expect(admin('GET', '/workspaces/' + doc + '/members')).rejects.toThrow('not_found')
})

it('keeps a later refresh queued until its own watermark completes and rejects unapproved filters', async () => {
  const { db, admin, create } = await fixture()
  const { source_id, operation_id, body } = await create()
  await expect(
    admin('POST', '/sources', {
      ...body,
      selection: [{ partition: 'incident', fields: ['title'], filter_id: 'unapproved' }],
    }),
  ).rejects.toThrow()
  await scope(db)
  await db.query("update lake.streams set stage='running',lease_until=500 where source_id=$1", [source_id])
  const later = await admin('POST', '/sources/' + source_id + '/refresh', {
    partitions: ['incident'],
    reason: 'check',
  })
  await scope(db)
  await db.query("update lake.sync_parts set coverage='complete',success_ms=100 where source_id=$1", [
    source_id,
  ])
  await db.query("update lake.streams set stage='queued',lease_until=null,finished=1 where source_id=$1", [
    source_id,
  ])
  expect((await admin('GET', '/operations/' + operation_id)).state).toBe('succeeded')
  expect((await admin('GET', '/operations/' + later.operation_id)).state).toBe('queued')
  await admin('GET', '/sources/' + source_id + '/status')
  await admin('GET', '/operations')
})
