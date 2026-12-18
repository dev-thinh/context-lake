import { expect, it } from 'vitest'
import { database, ids, scope, seed, local, external, connection } from '../fixtures/payments.js'
import { registerSource } from '../../src/sources/registry.js'
import { upsert, deletion, profile } from '../fixtures/resource-pages.js'
import { normalizeBatch } from '../../src/resources/normalize.js'
import { appendVersion } from '../../src/resources/versions.js'
import { setAccess, readResource, blockUnavailable } from '../../src/resources/access.js'

const db = database()
const policy = {
  state: 'verified',
  validUntil: '2099-01-01T00:00:00Z',
  readers: { [ids.a]: ['title', 'script'], [ids.b]: ['title', 'script'] },
} as const

async function setup(spec: typeof external | typeof local = external) {
  const q = db()
  const sourceId = await registerSource(q, spec)
  await q.query('reset role')
  await q.query("update lake.sources set status='active' where source_id=$1", [sourceId])
  for (const actor of [ids.a, ids.b])
    await q.query('insert into lake.source_grants values ($1,$2,$3,$4)', [
      ids.t1,
      ids.payments,
      sourceId,
      actor,
    ])
  await scope(q)
  for (let i = 1; i <= 5; i++)
    await q.query('insert into lake.publications values ($1,$2,1,$3,$4)', [
      ids.t1,
      sourceId,
      i,
      i === 1 ? null : i - 1,
    ])
  const binding = {
    tenantId: ids.t1,
    sourceId,
    epoch: '1',
    accessDomainId: spec.permissionDomain,
    complete: true,
    connectionId: 'connectionId' in spec ? spec.connectionId : ids.cn,
    configVersion: '1',
  }
  return {
    sourceId,
    epoch: '1',
    change: (r: unknown, epoch = '1') => ({
      ...normalizeBatch([r], profile).changes[0],
      binding: { ...binding, epoch },
    }),
  }
}
it('isolates instances and lifetimes, retains rename history and tombstone evidence', async () => {
  const q = db()
  await seed(q)
  const dev = await setup()
  await connection(q, ids.cn2, ids.domain, 'TEST')
  const test = await setup({ ...external, connectionId: ids.cn2, containerId: 'TEST' })
  const v1 = await appendVersion(q, dev, '1', dev.change(upsert()), policy)
  const v2 = await appendVersion(q, dev, '2', dev.change(upsert('001', 'New')), policy)
  const other = await appendVersion(q, test, '1', test.change(upsert()), policy)
  expect(v1.resourceId).not.toBe(other.resourceId)
  expect(v2.resourceId).toBe(v1.resourceId)
  expect(v1.versionId).not.toBe(v2.versionId)
  await scope(q, ids.t1, ids.a, 'lake_api')
  expect(await readResource(q, v1, ids.payments, '1')).toMatchObject({
    fields: { title: 'Café' },
    aliases: ['Café'],
  })
  expect(await readResource(q, v1, ids.payments)).toMatchObject({
    fields: { title: 'New' },
    aliases: ['New'],
  })
  await scope(q)
  const gone = await appendVersion(q, dev, '3', dev.change(deletion()))
  expect(gone.resourceId).toBe(v1.resourceId)
  const fresh = await appendVersion(q, dev, '4', dev.change(upsert()), policy)
  expect(fresh.resourceId).not.toBe(v1.resourceId)
  expect(
    (await q.query("select deletion_proof from lake.resource_versions where state='tombstone'")).rows,
  ).toEqual([{ deletion_proof: 'confirmed' }])
  await scope(q, ids.t1, ids.a, 'lake_api')
  expect(await readResource(q, v1, ids.payments, '1')).toBeNull()
  expect(await readResource(q, fresh, ids.payments, '1')).toBeNull()
  expect(await readResource(q, other, ids.payments)).toMatchObject({ fields: { title: 'Café' } })
})
it('uses stable file IDs and keeps equal titles independent', async () => {
  const q = db()
  await seed(q)
  const library = await setup(local)
  const files = []
  for (const id of ['1', '01']) {
    const file = {
      ...upsert(id),
      fields: { title: 'Same' },
      key: { kind: 'document', externalId: id },
      proof: { ...upsert(id).proof, locator: 'document/' + id + '#L1-L2' },
    }
    const normalized = normalizeBatch([file], {
      ...profile,
      file: true,
      kind: 'document',
      partition: 'document',
    }).changes[0]
    files.push((await appendVersion(q, library, '1', normalized, policy)).resourceId)
  }
  expect(new Set(files).size).toBe(2)
})
it('intersects version and current ACL on pins, aliases, actor, workspace, and latest unknown state', async () => {
  const q = db()
  await seed(q)
  const s = await setup()
  const ref = await appendVersion(q, s, '1', s.change(upsert()), policy)
  const narrow = { ...policy, readers: { [ids.a]: ['script'], [ids.b]: ['title'] } }
  await setAccess(q, ref, narrow)
  await scope(q, ids.t1, ids.b, 'lake_api')
  expect((await readResource(q, ref, ids.payments, '1'))?.fields).toEqual({ title: 'Café' })
  expect(await readResource(q, ref, ids.support)).toBeNull()
  await scope(q, ids.t1, ids.a, 'lake_api')
  expect(await readResource(q, ref, ids.payments)).toMatchObject({
    fields: { script: ' x\r\n' },
    aliases: [],
  })
  await scope(q)
  expect((await q.query('select * from lake.resource_versions')).rows).toHaveLength(1)
  const second = await appendVersion(q, s, '2', s.change(upsert('001', 'r2')), narrow)
  await setAccess(q, ref, policy)
  await scope(q, ids.t1, ids.b, 'lake_api')
  expect((await readResource(q, second, ids.payments, '2'))?.fields).toEqual({ title: 'r2' })
  await scope(q)
  await setAccess(q, ref, { state: 'unknown' })
  await scope(q, ids.t1, ids.a, 'lake_api')
  expect(await readResource(q, ref, ids.payments, '1')).toBeNull()
  await expect(q.query('select * from lake.resource_versions')).rejects.toMatchObject({ code: '42501' })
})
it('rejects immutable payload updates and stale writes', async () => {
  const q = db()
  await seed(q)
  const s = await setup()
  await appendVersion(q, s, '2', s.change(upsert()), policy)
  await expect(appendVersion(q, s, '1', s.change(upsert()), policy)).rejects.toThrow('stale_revision')
  await expect(q.query("update lake.resource_versions set attributes='{}'")).rejects.toMatchObject({
    code: '42501',
  })
})
it('blocks a missing field on old pins and blocks unavailable objects without deleting them', async () => {
  const q = db()
  await seed(q)
  const s = await setup()
  const ref = await appendVersion(q, s, '1', s.change(upsert()), policy)
  await appendVersion(q, s, '2', s.change({ ...upsert(), fields: { title: 'New' } }), policy)
  await scope(q, ids.t1, ids.a, 'lake_api')
  expect((await readResource(q, ref, ids.payments, '1'))?.fields).toEqual({ title: 'Café' })
  await scope(q)
  await blockUnavailable(q, s, { op: 'unavailable', key: upsert().key, reason: 'acl' })
  expect((await q.query("select * from lake.resource_versions where state='tombstone'")).rows).toHaveLength(0)
  await scope(q, ids.t1, ids.a, 'lake_api')
  expect(await readResource(q, ref, ids.payments)).toBeNull()
})
it('isolates epochs and tenant history and enforces deferred interval checks', async () => {
  const q = db()
  await seed(q)
  const s = await setup()
  const ref = await appendVersion(q, s, '1', s.change(upsert()), policy)
  await appendVersion(q, s, '2', s.change(upsert('001', 'Updated')), policy)
  await q.query('set constraints all immediate')
  await q.query('insert into lake.source_epochs values ($1,$2,2)', [ids.t1, s.sourceId])
  await q.query('insert into lake.publications values ($1,$2,2,1,null)', [ids.t1, s.sourceId])
  const other = await appendVersion(q, { ...s, epoch: '2' }, '1', s.change(upsert(), '2'), policy)
  expect(other.resourceId).not.toBe(ref.resourceId)
  await scope(q, ids.t2, ids.d)
  expect((await q.query('select * from lake.resource_versions')).rows).toHaveLength(0)
  await scope(q, ids.t2, ids.d, 'lake_api')
  expect(await readResource(q, ref, ids.payments, '1')).toBeNull()
  await scope(q)
  await expect(
    q.query('update lake.resource_versions set valid_to=4 where epoch=1 and valid_to is null'),
  ).rejects.toThrow('invalid version transition')
})
it.each(['connection', 'membership', 'grant', 'policy'])(
  'fails closed on expiry of %s',
  async (dependency) => {
    const q = db()
    await seed(q)
    const s = await setup()
    const ref = await appendVersion(q, s, '1', s.change(upsert()), policy)
    if (dependency === 'policy') await setAccess(q, ref, { ...policy, validUntil: '2020-01-01T00:00:00Z' })
    await q.query('reset role')
    if (dependency === 'membership') await q.query('update lake.memberships set expires_at=now()')
    if (dependency === 'grant') await q.query('update lake.source_grants set expires_at=now()')
    if (dependency === 'connection') await q.query('update lake.connections set verified_until=now()')
    await scope(q, ids.t1, ids.a, 'lake_api')
    expect(await readResource(q, ref, ids.payments, '1')).toBeNull()
  },
)
