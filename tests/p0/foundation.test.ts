import { it, expect } from 'vitest'
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto'
import { mkdtemp, chmod, rmdir } from 'node:fs/promises'
import pg from 'pg'
import { database, ids, seed, scope, external } from '../fixtures/payments.ts'
import { registerSource } from '../../src/sources/registry.ts'
import { setPrincipal } from '../../src/db/transaction.ts'
import { trust, ready } from '../../src/runtime/config.ts'
import { authenticate } from '../../src/auth/authenticate.ts'
import { resolve } from '../../src/auth/principal.ts'
import { actions, authorized, grant } from '../../src/auth/authorize.ts'
import { bootstrap } from '../../src/admin/bootstrap.ts'
import { administrator, invite, accept, membership, workspace } from '../../src/admin/memberships.ts'
import { contract, validateRequest } from '../../src/http/validate.ts'
import { secretForJob } from '../../src/security/secrets.ts'
import { readBlob } from '../../src/storage/objects.ts'
import { publicError } from '../../src/http/errors.ts'

const db = database()
const expires = Math.floor(Date.now() / 1000) + 500
const user = { issuer: 'fixture', subject: ids.a, expires }
async function setup() {
  const q = db()
  await seed(q)
  await q.query('reset role')
  await q.query('update lake.principals set administrator=true where principal_id=$1', [ids.a])
  await q.query("update lake.principals set kind='service' where principal_id=$1", [ids.b])
  await q.query('set local role lake_control')
  return q
}

it('checks signed issuer, audience, lifetime and signature before trusting subject', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const config = {
    issuer: 'fixture',
    audience: 'lake',
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  }
  const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url')
  function token(changes: object) {
    const data =
      encode({ alg: 'RS256' }) +
      '.' +
      encode({ iss: 'fixture', aud: 'lake', sub: ids.a, exp: expires, ...changes })
    return data + '.' + sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')
  }
  expect(authenticate(token({ admin: true }), config)).toEqual(user)
  for (const bad of [
    token({ aud: 'other' }),
    token({ iss: 'wrong' }),
    token({ exp: 1 }),
    token({}) + '.bad',
    token({ nbf: expires }),
  ])
    expect(() => authenticate(bad, config)).toThrow('invalid_identity')
})
it('rejects guessed tenants, owners, locked users and service elevation', async () => {
  const q = await setup()
  expect(Object.isFrozen(await resolve(q, user, ids.t1, ids.payments))).toBe(true)
  await expect(resolve(q, { ...user, subject: ids.d }, ids.t1)).rejects.toThrow()
  const validate = (body: Record<string, unknown>) =>
    validateRequest(contract('POST', '/workspaces'), body, { 'idempotency-key': randomUUID() }, new URLSearchParams())
  expect(() => validate({ name: 'test' })).not.toThrow()
  expect(() => validate({ name: 'test', owner: ids.d })).toThrow('INVALID_REQUEST')
  await expect(administrator(q, ids.b, true)).rejects.toThrow()
  const service = await resolve(q, { ...user, subject: ids.b }, ids.t1)
  expect(service.admin).toBe(false)
  await expect(workspace(q, 'bad')).rejects.toThrow()
  await q.query('update lake.principals set locked=true where principal_id=$1', [ids.b])
  await expect(resolve(q, { ...user, subject: ids.b }, ids.t1)).rejects.toThrow()
})
it('binds one-use invitations, changes role, revokes membership and preserves last admin', async () => {
  const q = await setup()
  await expect(administrator(q, ids.a, false)).rejects.toThrow()
  const w = await workspace(q, 'New')
  const issue = () => invite(q, w, ids.c, 'manager', new Date(Date.now() + 60000).toISOString())
  const old = await issue()
  await q.query("update lake.invitations set expires_at=now()-interval '1 hour'")
  const id = await issue()
  const c = { ...user, subject: ids.c }
  await expect(accept(q, ids.t1, old, c)).rejects.toThrow()
  await expect(accept(q, ids.t1, id, user)).rejects.toThrow()
  expect(await accept(q, ids.t1, id, c)).toBe(ids.c)
  await expect(accept(q, ids.t1, id, c)).rejects.toThrow()
  await resolve(q, user, ids.t1)
  await membership(q, w, ids.c, 'member')
  await membership(q, w, ids.c, null)
  await expect(resolve(q, c, ids.t1, w)).rejects.toThrow()
  await resolve(q, user, ids.t1)
  await administrator(q, ids.c, true)
  await administrator(q, ids.a, false)
  await expect(workspace(q, 'no')).rejects.toThrow()
})
it('separates actions, expiry and revocation on the primary and binds worker secrets', async () => {
  const q = await setup()
  await scope(q)
  const source = await registerSource(q, external)
  await q.query('reset role')
  await q.query("update lake.sources set status='active'")
  await q.query('insert into lake.memberships values($1,$2,$3)', [ids.t1, ids.payments, ids.c])
  await scope(q)
  const secret = secretForJob(q, { source, connection: ids.cn, version: '1' }, async () => {
    throw Error('PRIVATE')
  })
  await expect(secret(ids.cn2)).rejects.toThrow(/^secret_unavailable$/)
  await expect(secret(ids.cn)).rejects.toThrow(/^secret_unavailable$/)
  expect(
    await secretForJob(q, { source, connection: ids.cn, version: '1' }, async (ref) => ref)(ids.cn),
  ).toBe('vault://fixture/v1')
  await q.query('set local role lake_control')
  const target = { workspace: ids.payments, source, domain: ids.domain }
  const as = (actorId: string) => setPrincipal(q, { tenantId: ids.t1, actorId })
  for (const action of actions) {
    await grant(q, target, ids.c, action, new Date(0))
    await as(ids.c)
    expect(await authorized(q, target, action)).toBe(false)
    await as(ids.a)
    await grant(q, target, ids.c, action, null)
    await as(ids.c)
    for (const other of actions) expect(await authorized(q, target, other)).toBe(action === other)
    expect(await authorized(q, { ...target, domain: ids.domain2 }, action)).toBe(false)
    await as(ids.a)
    await grant(q, target, ids.c, action, false)
    await as(ids.c)
    expect(await authorized(q, target, action)).toBe(false)
    await as(ids.a)
  }
  for (const actor of [ids.a, ids.b]) await grant(q, target, actor, 'read', null)
  for (const actor of [ids.a, ids.b]) {
    await as(actor)
    expect(await authorized(q, target, 'read')).toBe(true)
  }
  await q.query('reset role')
  expect(JSON.stringify((await q.query('select * from lake.audit')).rows)).not.toContain('PRIVATE')
})
it('blocks missing identity, public store, unavailable DB, owner login and guessed blobs', async () => {
  expect(() => trust({})).toThrow()
  const root = await mkdtemp('/tmp/lake-test-')
  try {
    const q = db()
    await expect(ready(q, root, 'lake_control')).rejects.toThrow()
    await expect(
      ready(
        {
          query: async () => {
            throw Error('offline')
          },
        },
        root,
        'lake_worker',
      ),
    ).rejects.toThrow('offline')
    await scope(q, ids.t1, ids.a, 'lake_api')
    await expect(
      readBlob(q, root, {
        workspace: ids.payments,
        source: ids.cn,
        resource: ids.b,
        epoch: '1',
        revision: '1',
        field: 'title',
      }),
    ).rejects.toThrow(/^forbidden$/)
    await chmod(root, 0o755)
    await expect(ready(q, root, 'lake_control')).rejects.toThrow('unsafe_store')
    expect(publicError(Error('forbidden'))).toEqual({
      status: 403,
      data: {
        request_id: expect.any(String),
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN', retryable: false },
      },
    })
  } finally {
    await rmdir(root)
  }
})
it('creates exactly one admin from a deployment request and leaves content empty', async () => {
  const q = db()
  await q.query('rollback')
  const tenantId = randomUUID()
  const request = { ...user, tenantId, name: 'Test' }
  const run = async () => {
    if (!process.env.TEST_DATABASE_URL) return bootstrap(q, user, request)
    const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL })
    await client.connect()
    try {
      return await bootstrap(client, user, request)
    } finally {
      await client.end()
    }
  }
  const results = process.env.TEST_DATABASE_URL
    ? await Promise.all([run(), run()])
    : [await run(), await run()]
  expect(results.filter((r) => r.created)).toHaveLength(1)
  expect(
    (await q.query('select from lake.principals where administrator and tenant_id=$1', [tenantId])).rows,
  ).toHaveLength(1)
  for (const table of ['sources', 'resources', 'publications', 'resource_versions'])
    expect((await q.query('select from lake.' + table)).rows).toHaveLength(0)
  await q.query('begin')
  for (const table of ['audit', 'principals', 'tenants'])
    await q.query('delete from lake.' + table + ' where tenant_id=$1', [tenantId])
  await q.query('commit')
  await q.query('begin')
})
