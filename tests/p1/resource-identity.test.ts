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

it('G0.2 checks both endpoints, evidence and summary field on real versioned resources', async () => {
  const { visibleRelation } = await import('../../src/auth/authorize.ts')
  const q = db()
  await seed(q)
  const source = await setup()
  const refs: {
    source: string
    resource: string
    version: string
    epoch: string
    revision: string
    field: string
  }[] = []
  for (const key of ['001', '002', '003', '004']) {
    const ref = await appendVersion(q, source, '1', source.change(upsert(key)), policy)
    refs.push({
      source: source.sourceId,
      resource: ref.resourceId,
      version: ref.versionId,
      epoch: '1',
      revision: '1',
      field: 'title',
    })
  }
  const check = async () => {
    await scope(q, ids.t1, ids.a, 'lake_api')
    return visibleRelation(q, ids.payments, {
      from: refs[0],
      to: refs[1],
      evidence: refs[2],
      inputs: [refs[3]],
    })
  }
  expect(await check()).toBe(true)
  for (const item of refs) {
    await scope(q)
    const ref = { ...source, resourceId: item.resource }
    await setAccess(q, ref, { ...policy, readers: { [ids.a]: ['script'] } })
    expect(await check()).toBe(false)
    await scope(q)
    await setAccess(q, ref, policy)
    expect(await check()).toBe(true)
  }
})
it('reads only the exact bound field blob and blocks the old reference after revocation', async () => {
  const { readBlob } = await import('../../src/storage/objects.ts')
  const { createHash } = await import('node:crypto')
  const { mkdtemp, writeFile, unlink, rmdir } = await import('node:fs/promises')
  const q = db()
  await seed(q)
  const source = await setup()
  const v = await appendVersion(q, source, '1', source.change(upsert()), policy)
  const digest = createHash('sha256').update('Café').digest()
  await q.query("insert into lake.field_objects values($1,$2,1,$3,$4,$5,decode($6,'hex'))", [
    ids.t1,
    v.sourceId,
    v.resourceId,
    v.versionId,
    'title',
    digest.toString('hex'),
  ])
  const root = await mkdtemp('/tmp/lake-private-')
  const file = root + '/' + ids.t1 + '-' + digest.toString('hex')
  await writeFile(file, 'Café')
  try {
    const ref = {
      workspace: ids.payments,
      source: v.sourceId,
      epoch: '1',
      resource: v.resourceId,
      revision: '1',
      field: 'title',
    }
    await scope(q, ids.t1, ids.a, 'lake_api')
    expect((await readBlob(q, root, ref)).toString()).toBe('Café')
    await expect(readBlob(q, root, { ...ref, field: 'script' })).rejects.toThrow('forbidden')
    await scope(q)
    await setAccess(q, v, { state: 'blocked' })
    await scope(q, ids.t1, ids.a, 'lake_api')
    await expect(readBlob(q, root, ref)).rejects.toThrow('forbidden')
  } finally {
    await unlink(file)
    await rmdir(root)
  }
})

it('retains one content version across scans and honors the ACL published at each revision', async () => {
  const q = db()
  await seed(q)
  const source = await setup()
  const change = source.change(upsert())
  const first = await appendVersion(q, source, '1', change, policy)
  const narrow = { ...policy, readers: { [ids.a]: ['title'] } }
  await setAccess(q, first, {
    ...policy,
    readers: { ...policy.readers, [ids.a]: ['script', 'title', 'script'] },
  })
  for (let rev = 2; rev <= 11; rev++) {
    if (rev > 5)
      await q.query('insert into lake.publications values ($1,$2,1,$3,$4)', [
        ids.t1,
        source.sourceId,
        rev,
        rev - 1,
      ])
    const next = await appendVersion(q, source, String(rev), change, rev === 3 ? narrow : policy)
    expect(next).toEqual(first)
  }
  expect((await q.query('select * from lake.resource_versions')).rows).toHaveLength(1)
  expect((await q.query('select * from lake.resource_acl')).rows).toHaveLength(3)
  expect((await q.query('select * from lake.revision_acl')).rows).toHaveLength(2)
  await expect(appendVersion(q, source, '6', change, policy)).rejects.toThrow('stale_revision')
  await scope(q, ids.t1, ids.a, 'lake_api')
  expect((await readResource(q, first, ids.payments, '3'))?.fields).toEqual({ title: 'Café' })
  expect((await readResource(q, first, ids.payments, '4'))?.fields).toHaveProperty('script')
})

it('keeps a 1 MiB script out of JSONB, shares bytes on rename and denies revoked pins', async () => {
  const { mkdtemp, readdir, rm } = await import('node:fs/promises')
  const { localStore } = await import('../../src/storage/local.ts')
  const { readBlob } = await import('../../src/storage/objects.ts')
  const q = db()
  await seed(q)
  const source = await setup()
  const root = await mkdtemp('/tmp/lake-objects-')
  const store = localStore(root)
  const script = 'x'.repeat(1024 * 1024)
  const item = (title: string) => source.change({ ...upsert(), fields: { title, script } })
  try {
    const v = await appendVersion(q, source, '1', item('first'), policy, store)
    await appendVersion(q, source, '2', item('second'), policy, store)
    expect(await readdir(root)).toHaveLength(1)
    const result =
      await q.query(`select attributes->'script' as marker, octet_length(attributes::text) as size
      from lake.resource_versions`)
    expect(result.rows).toHaveLength(2)
    for (const row of result.rows) {
      expect(row.marker).toEqual({ storage: 'object' })
      expect(row.size).toBeLessThan(100)
    }
    const ref = {
      workspace: ids.payments,
      source: v.sourceId,
      epoch: '1',
      resource: v.resourceId,
      revision: '1',
      field: 'script',
    }
    await scope(q, ids.t1, ids.a, 'lake_api')
    expect((await readBlob(q, store, ref)).toString()).toBe(script)
    const faulty = { ...store, get: async () => Buffer.from('corrupt') }
    await expect(readBlob(q, faulty, ref)).rejects.toThrow('forbidden')
    const revokedDuringRead = {
      ...store,
      get: async (...args: Parameters<typeof store.get>) => {
        const bytes = await store.get(...args)
        await scope(q)
        await setAccess(q, v, { state: 'blocked' })
        await scope(q, ids.t1, ids.a, 'lake_api')
        return bytes
      },
    }
    await expect(readBlob(q, revokedDuringRead, ref)).rejects.toThrow('forbidden')
    await scope(q)
    await appendVersion(q, source, '3', item('second'), { ...policy, readers: { [ids.a]: ['title'] } }, store)
    await scope(q, ids.t1, ids.a, 'lake_api')
    await expect(readBlob(q, root, ref)).rejects.toThrow('forbidden')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rolls back the identity and ACL on storage failure and permits retry', async () => {
  const q = db()
  await seed(q)
  const source = await setup()
  const change = source.change({ ...upsert(), fields: { title: 'ok', script: 'x'.repeat(4097) } })
  await q.query('savepoint attempt')
  await expect(appendVersion(q, source, '1', change, policy)).rejects.toThrow('missing_store')
  await q.query('rollback to attempt')
  const faulty = {
    put: async () => '0'.repeat(64),
    get: async () => Buffer.from('unused'),
  }
  await expect(appendVersion(q, source, '1', change, policy, faulty)).rejects.toThrow('digest_mismatch')
  await q.query('rollback to attempt')
  expect((await q.query('select * from lake.resources')).rows).toHaveLength(0)
  expect((await q.query('select * from lake.resource_acl')).rows).toHaveLength(0)
  await appendVersion(q, source, '1', source.change(upsert()), policy)
})

// Opt in on a disposable PostgreSQL instance. The fixture rolls back all three scans.
if (process.env.LAKE_STORAGE_BENCH === '1' && process.env.TEST_DATABASE_URL) {
  it('measures 10k records, an unchanged scan and one percent changed', async () => {
    const q = db()
    await seed(q)
    const source = await setup()
    const size = 10_000
    for (const rev of [1, 2, 3]) {
      const start = performance.now()
      for (let i = 0; i < size; i++) {
        const row = upsert(String(i), rev === 3 && i % 100 === 0 ? 'changed' : 'base')
        await appendVersion(q, source, String(rev), source.change(row), policy)
      }
      const ms = Math.round(performance.now() - start)
      const { rows } = await q.query(`select count(*)::int versions,
        sum(pg_column_size(attributes))::bigint as bytes,
        (select count(*)::int from lake.resource_acl) as acls
        from lake.resource_versions`)
      console.log({ rev, ms, ...rows[0] })
      expect(rows[0]).toMatchObject({ versions: rev === 3 ? 10100 : 10000, acls: 10000 })
    }
  }, 1_800_000)
}

// PGlite runs in single-user mode and does not expose advisory locks in pg_locks.
if (process.env.TEST_DATABASE_URL) {
  it('uses one transaction advisory lock for multiple IDs in a source epoch', async () => {
    const q = db()
    await seed(q)
    const source = await setup()
    const locks = async () =>
      (
        await q.query(
          "select objid, classid from pg_locks where locktype='advisory' and pid=pg_backend_pid()",
        )
      ).rows
    const before = await locks()
    await appendVersion(q, source, '1', source.change(upsert('a')), policy)
    const first = await locks()
    expect(first).toHaveLength(before.length + 1)
    await appendVersion(q, source, '1', source.change(upsert('b')), policy)
    expect(await locks()).toEqual(expect.arrayContaining(first))
    expect(await locks()).toHaveLength(first.length)
  })
}
