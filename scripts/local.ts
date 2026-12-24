import { createVerifierPool } from './local-verifier.ts'
import { resolve } from 'node:path'
import { mkdir, lstat, unlink } from 'node:fs/promises'
import { createServer as socketServer } from 'node:net'
import { once } from 'node:events'
import { existingItsm, nativeLogin } from './itsm-local.ts'
import { defaults } from '../src/sync/lease.ts'
import { existsSync, readFileSync } from 'node:fs'
import { environment, type Config } from '../src/connectors/servicenow/runtime.ts'
import { localSnow, masterKey } from '../src/connectors/servicenow/local.ts'
import { personalVerifier } from '../src/connectors/servicenow/personal.ts'
import { selfPath } from '../src/connectors/servicenow/client.ts'
import { tables } from '../src/connectors/servicenow/tables.ts'
import type { Wire } from '../src/connectors/servicenow/client.ts'
import pg from 'pg'
import { loadE5 } from '../src/enrichment/e5.ts'
import { indexNext } from '../src/enrichment/local.ts'
import { workerTransaction } from '../src/runtime/dispatch.ts'
import { randomBytes, generateKeyPairSync, randomUUID } from 'node:crypto'
import { chmod, writeFile } from 'node:fs/promises'
import { migrate } from '../src/db/migrate.ts'
import { bootstrap } from '../src/admin/bootstrap.ts'
import { serve } from '../src/runtime/server.ts'

const native = process.argv[2] === '--native'
const host = native ? resolve('.itsm/pg') : 'postgres'
const dir = native ? resolve('.itsm/private') : '/private'
const root = native ? dir + '/objects' : dir
const port = native ? (process.env.LAKE_NATIVE_PORT ?? '8787') : '8080'
if (native) {
  if (process.env.S3_BUCKET || process.env.DOCUMENT_ACTORS) throw Error('native_local_only')
  process.env.PGDATABASE = 'lake_local'
  process.env.LAKE_CHAT = 'llama'
  process.env.LAKE_LLAMA_SOCKET = dir + '/llama.sock'
  await mkdir(root, { recursive: true, mode: 0o700 })
}
const database = process.env.PGDATABASE
if (database !== 'lake_local' && database !== 'lake_test') throw Error('wrong_database')
const test = database === 'lake_test'
const dbName = native ? 'postgres' : database
const db = new pg.Client({
  host, user: 'postgres', database: dbName,
  ...(native ? { password: readFileSync(dir + '/key', 'utf8') } : {}),
})
await db.connect()
delete process.env.PGPASSWORD
if (native && !(await db.query('select pg_try_advisory_lock(920872) ok')).rows[0].ok)
  throw Error('native_already_running')
await migrate({ query: db.query.bind(db), exec: (sql) => db.query(sql) })
const itsm = native && existsSync(dir + '/identity.json') ? await existingItsm(db, dir) : undefined
const issuer = itsm ? 'local-itsm' : 'local'
const id = { issuer, subject: itsm ? 'dev' : 'owner', expires: Math.floor(Date.now() / 1000) + 300 }
const existing = itsm ? { tenant_id: itsm.tenantId } : (
  await db.query('select tenant_id from lake.principals where issuer=$1 and subject=$2', [issuer, id.subject])
).rows[0]
const tenantId = existing?.tenant_id ?? randomUUID()
if (!existing) {
  await bootstrap(db, id, { ...id, tenantId, name: 'Context Lake' })
}
const actorId = itsm?.actorId ?? (
  await db.query('select principal_id from lake.principals where tenant_id=$1 and issuer=$2 and subject=$3', [
    tenantId,
    issuer,
    id.subject,
  ])
).rows[0].principal_id
if (!existing) {
  const ws = randomUUID()
  await db.query('begin')
  await db.query('insert into lake.workspaces(tenant_id,workspace_id,name) values($1,$2,$3)', [
    tenantId,
    ws,
    test ? 'Payments' : 'Không gian chính',
  ])
  await db.query(
    "insert into lake.memberships(tenant_id,workspace_id,principal_id,role_name) values($1,$2,$3,'manager')",
    [tenantId, ws, actorId],
  )
  if (test)
    for (const subject of ['B', 'C']) {
      const user = randomUUID()
      await db.query(
        'insert into lake.principals(tenant_id,principal_id,issuer,subject) values($1,$2,$3,$4)',
        [tenantId, user, issuer, subject],
      )
      await db.query('insert into lake.memberships(tenant_id,workspace_id,principal_id) values($1,$2,$3)', [
        tenantId,
        ws,
        user,
      ])
    }
  await db.query('commit')
}
for (const role of ['lake_worker', 'lake_control']) {
  const user = 'local_' + role
  const password = randomBytes(32).toString('hex')
  if (!(await db.query('select from pg_roles where rolname=$1', [user])).rowCount)
    await db.query('create role ' + user + ' login noinherit in role ' + role)
  await db.query('alter role ' + user + " password '" + password + "'")
  process.env[role === 'lake_worker' ? 'WORKER_DATABASE_URL' : 'API_DATABASE_URL'] =
    'postgres://' + user + ':' + password + (native ? '@localhost/postgres?host=' + encodeURIComponent(host) : '@postgres/' + database)
}
await db.query(
  'update lake.principals set display_name=$1 where tenant_id=$2 and principal_id=$3 and display_name is null',
  ['Chủ không gian', tenantId, actorId],
)
const extra = test
  ? (
      await db.query("select principal_id from lake.principals where tenant_id=$1 and subject='B'", [
        tenantId,
      ])
    ).rows.map((r) => r.principal_id)
  : []
const rows = (
  await db.query(
    "select l.connection_id,l.config_version::text,l.envelope from lake.local_connections l join lake.connections c using(tenant_id,connection_id,config_version) where l.tenant_id=$1 and c.state<>'removed'",
    [tenantId],
  )
).rows
const verifierPool = await createVerifierPool(db, host, dbName)
await db.end()
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
if (!native) {
  await writeFile('/run/login/key', privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  await writeFile('/run/login/tenant', tenantId, { mode: 0o600 })
}
const actor = { tenantId, actorId }
await chmod(root, 0o700)
Object.assign(process.env, {
  OIDC_ISSUER: issuer,
  OIDC_AUDIENCE: 'lake',
  OIDC_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
  OBJECT_ROOT: root,
  DOCUMENT_ACTOR: JSON.stringify(actor),
  LAKE_BIND_HOST: native ? '127.0.0.1' : '0.0.0.0',
  PORT: port,
})
const offlineWire: Wire = async (path, headers) => {
  if (path === '/oauth_token.do')
    return { status: 200, data: { access_token: 'fixture', token_type: 'bearer', expires_in: 3600 } }
  if (
    !['Basic ' + Buffer.from('fixture:offline').toString('base64'), 'Bearer fixture'].includes(
      headers.Authorization,
    )
  )
    return { status: 401, data: {} }
  if (path === selfPath) return { status: 200, data: { result: [{ sys_id: 'b'.repeat(32), user_name: 'fixture' }] } }
  const table = tables.find((t) => path.startsWith('/api/now/table/' + t.partition + '?'))
  if (!table) return { status: 403, data: {} }
  // Simulate network latency on metadata checks, including the full catalog.
  if (decodeURIComponent(path).includes('sys_id=')) await new Promise((resolve) => setTimeout(resolve, 560))
  return {
    status: 200,
    count: 1,
    data: {
      result: [
        {
          ...Object.fromEntries(table.mandatory.map((field) => [field, 'fixture'])),
          sys_id: 'a'.repeat(32),
          sys_updated_on: '2020-01-01 00:00:00',
          name: 'Offline fixture',
          label: 'Offline fixture',
        },
      ],
    },
  }
}
const settings = dir + '/servicenow.json'
const config: Pick<Config, 'instances' | 'confirmedDeletes'> & { origins?: Record<string, string> } =
  !test && existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : { instances: [] }
const trusted = {
  ...config.origins,
  ...(itsm ? { [itsm.instance.origin]: itsm.instance.container } : {}),
  ...Object.fromEntries(config.instances.map((i) => [i.origin, i.container])),
}
process.env.CONNECTION_ORIGINS = JSON.stringify(trusted)
const local = localSnow(
  actor,
  await masterKey(dir, !!rows.length),
  rows,
  new Map(Object.entries(trusted)),
  test ? async () => ['8.8.8.8'] : undefined,
  test ? () => offlineWire : undefined,
  extra,
)
if (itsm) local.instances.set(itsm.instance.connection, itsm.instance)
local.personal = personalVerifier(verifierPool, actor, local.instances, test ? () => offlineWire : itsm?.wire)
if (!test || process.env.TEST_E5 === '1') {
  await loadE5()
  const pool = new pg.Pool({
    connectionString: process.env.WORKER_DATABASE_URL,
    max: 1,
    statement_timeout: 60000,
  })
  pool.on('error', () => console.warn('index_pool_error'))
  const tx = workerTransaction(pool, actor)
  // Raw corpus totals are only for the synthetic offline fixture.
  if(test) local.stats = () =>
    tx(
      async (db) =>
        (
          await db.query(
            `select t.source_id, a.nodes, a.chunks, b.done, b.total
 from lake.streams t join lake.sources s using(tenant_id,source_id)
 cross join lateral (
 select count(distinct g.resource_id)::int nodes,count(c.occurrence_id)::int chunks
 from lake.graph_versions g left join lake.chunks c using(tenant_id,source_id,epoch,resource_id,version_id)
 where g.tenant_id=t.tenant_id and g.source_id=t.source_id and g.epoch=t.epoch and g.active
 ) a
 cross join lateral (
 select count(*) filter(where j.state='done')::int done,count(*)::int total from lake.embedding_jobs j
 where j.tenant_id=t.tenant_id and j.source_id=t.source_id and j.epoch=t.epoch
 and j.profile='e5-small-int8-v1' and j.state in ('done','ready','leased')
 ) b
 where s.status='active' and t.tenant_id=$1 and t.approved_by=$2`,
            [actor.tenantId, actor.actorId],
          )
        ).rows,
    )
  const tick = async () => {
    let busy = false
    try {
      busy = await indexNext(tx)
    } catch (e) {
      console.warn('index_error', (e as { code?: string }).code ?? 'model_error')
    }
    setTimeout(tick, busy ? 400 : 3000)
  }
  void tick()
}
const api = serve(false, undefined, local)
if (native) await once(api, 'listening')
process.env.PORT = native ? (process.env.LAKE_NATIVE_WORKER_PORT ?? '8789') : '8081'
const worker = serve(true, {
  scheduled: !native || process.env.LAKE_NATIVE_SCHEDULE === '1',
  limits: itsm ? { ...defaults, resumeItsmDev: true, job: { requests: 240, bytes: 32 * 1024 * 1024, ms: 300000 } } : undefined,
  actor,
  environment: environment(
    { ...config, actor, local, vaultRoot: dir + '/vault' },
    root,
    undefined,
    test ? () => offlineWire : itsm ? (i) => itsm.wire(i.origin, i.addresses) : undefined,
    Date.now,
    itsm?.scoped,
  ),
  eventKey: () => {
    throw Error('unsupported')
  },
})
if (native) {
  await once(worker, 'listening')
  // SSH on the Podman host can reach the shared work volume, not container loopback.
  if (existsSync('/run/.containerenv')) {
    const path = dir + '/ui.sock'
    const prior = await lstat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (prior) {
      if (!prior.isSocket()) throw Error('native_socket_path_occupied')
      await unlink(path)
    }
    const bridge = socketServer((socket) => api.emit('connection', socket))
    bridge.listen(path)
    await once(bridge, 'listening')
    await chmod(path, 0o600)
    api.once('close', () => bridge.close())
  }
  await nativeLogin(dir, privateKey, tenantId, issuer, id.subject, port)
  console.log('Native API and worker listening on loopback')
}
