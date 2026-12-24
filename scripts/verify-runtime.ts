import { verifySync } from './verify-sync.ts'
// Disposable PostgreSQL only. Uses temporary logins and a synthetic issuer.
import { randomBytes, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdtemp, rm, mkdir, writeFile, chmod } from 'node:fs/promises'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import pg from 'pg'
import { serve } from '../src/runtime/server.ts'
import { bootstrap } from '../src/admin/bootstrap.ts'
import { setPrincipal } from '../src/db/transaction.ts'

const url = process.env.TEST_DATABASE_URL
if (!url || new URL(url).pathname !== '/lake_test') throw Error('test_database_required')
const db = new pg.Client({ connectionString: url })
await db.connect()
const root = await mkdtemp('/tmp/lake-runtime-')
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const tenantId = randomUUID()
const id = { issuer: 'fixture', subject: 'test-user', expires: Math.floor(Date.now() / 1000) + 300 }
const encode = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
function tokenFor(subject: string) {
  const data = encode({ alg: 'RS256' }) + '.' + encode({ iss: id.issuer, sub: subject, aud: 'lake', exp: id.expires })
  return data + '.' + sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')
}
const token = tokenFor(id.subject)
const logins: string[] = []
const runs = []
try {
  Object.assign(process.env, {
    PORT: '0',
    OBJECT_ROOT: root,
    OIDC_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    OIDC_ISSUER: id.issuer,
    OIDC_AUDIENCE: 'lake',
  })
  for (const worker of [false, true]) {
    const user = 'verify_' + randomBytes(8).toString('hex')
    const password = randomBytes(24).toString('hex')
    await db.query(
      `create role ${user} login noinherit password '${password}' in role ${worker ? 'lake_worker' : 'lake_control'}`,
    )
    logins.push(user)
    const dsn = new URL(url)
    dsn.username = user
    dsn.password = password
    process.env[worker ? 'WORKER_DATABASE_URL' : 'API_DATABASE_URL'] = dsn.href
  }
  await bootstrap(db, id, { ...id, tenantId, name: 'Empty' })
  for (const cycle of [1, 2]) {
    for (const worker of [false, true]) {
      const server = serve(worker)
      try {
        await once(server, 'listening')
        const address = server.address()
        assert(address && typeof address !== 'string')
        const base = 'http://127.0.0.1:' + address.port
        assert.equal((await fetch(base + '/live')).status, 200)
        assert.equal((await fetch(base + '/ready')).status, 200)
        const headers = { 'x-tenant-id': tenantId, Authorization: 'Bearer ' + token }
        assert.equal((await fetch(base + '/v1/session', { headers })).status, worker ? 404 : 200)
        if (!worker) {
          assert.equal((await fetch(base + '/session', { headers })).status, 404)
          assert.equal((await fetch(base + '/workspaces', { method: 'POST', headers })).status, 404)
          const resp = await fetch(base + '/v1/session', {
            headers: { ...headers, 'x-tenant-id': randomUUID() },
          })
          assert.equal(resp.status, 403)
          assert(!(await resp.text()).includes(token))
          if (cycle === 1) {
            const post = async (path: string, body: object, bearer = token, status = 201) => {
              const response = await fetch(base + '/v1' + path, {
                method: 'POST',
                headers: {
                  ...headers,
                  Authorization: 'Bearer ' + bearer,
                  'content-type': 'application/json',
                  'idempotency-key': randomUUID(),
                },
                body: JSON.stringify(body),
              })
              assert.equal(response.status, status, path)
              return response.json()
            }
            const { workspace_id } = await post('/workspaces', { name: 'Payments' })
            const subject = 'invited-user'
            const { principal_id } = await post('/principals', { issuer: id.issuer, subject, display_name: 'Tester' })
            const { invitation_id } = await post('/invitations', {
              workspace_id, principal_id, role: 'member', expires_at: new Date(Date.now() + 60000).toISOString(),
            })
            await post('/invitations/' + invitation_id + '/accept', {}, tokenFor(subject), 202)
          }
        }
        await chmod(root, 0o755)
        assert.equal((await fetch(base + '/ready')).status, 503)
        await chmod(root, 0o700)
        runs.push({ cycle, worker, live: true, ready: true, publicStoreBlocked: true })
      } finally {
        server.close()
        await once(server, 'close')
      }
    }
    for (const table of ['sources', 'resources', 'resource_versions', 'publications', 'field_objects'])
      assert.equal((await db.query('select from lake.' + table + ' limit 1')).rowCount, 0)
  }
  const actor = (
    await db.query('select principal_id from lake.principals where tenant_id=$1 and administrator', [
      tenantId,
    ])
  ).rows[0]
  await verifySync(tenantId, actor.principal_id, token)
  await mkdir('artifacts/p0', { recursive: true })
  await writeFile(
    'artifacts/p0/runtime.json',
    JSON.stringify(
      {
        runs,
        contentRows: 0,
        login: 'non-owner',
        migrations: (await db.query('select version from public.lake_migrations order by version')).rows,
      },
      null,
      2,
    ),
  )
} finally {
  // Maintenance triggers run as the RLS-bound reader even for this disposable owner.
  await db.query('begin')
  await setPrincipal(db, { tenantId, actorId: randomUUID() })
  for (const table of [
    'postings',
    'usage_outbox',
    'usage_holds',
    'quotas',
    'session_files',
    'submissions',
    'developer_access',
    'snapshots',
    'personal',
    'receipts',
    'run_history',
    'uploads',
    'documents',
    'source_grants',
    'invitations',
    'memberships',
    'outbox',
    'heads',
    'graph_mappings',
    'vector_bindings',
    'embedding_jobs',
    'enrichment',
    'chunks',
    'graph_versions',
    'declarations',
    'lexemes',
    'aliases',
    'field_objects',
    'remote_objects',
    'object_gc',
    'revision_acl',
    'resource_versions',
    'resource_acl',
    'resources',
    'publications',
    'reservations',
    'sync_events',
    'sync_parts',
    'streams',
    'workspace_sources',
    'source_connections',
    'source_epochs',
    'sources',
    'projection_changes',
    'probes',
    'discovery',
    'connections',
    'audit',
    'workspaces',
    'principals',
    'tenants',
  ])
    await db.query('delete from lake.' + table + ' where tenant_id=$1', [tenantId])
  await db.query('commit')
  for (const user of logins) await db.query('drop role ' + user)
  await db.end()
  await rm(root, { recursive: true, force: true })
}
