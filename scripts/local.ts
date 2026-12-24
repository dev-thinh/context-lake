// Single-user Docker development only. Never consume workstation OIDC or source credentials.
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

const database = process.env.PGDATABASE
if (database !== 'lake_local' && database !== 'lake_test') throw Error('wrong_database')
const test = database === 'lake_test'
const db = new pg.Client({ host: 'postgres', user: 'postgres', database })
await db.connect()
delete process.env.PGPASSWORD
await migrate({ query: db.query.bind(db), exec: (sql) => db.query(sql) })
const issuer = 'local'
const id = { issuer, subject: 'owner', expires: Math.floor(Date.now() / 1000) + 300 }
const existing = (
  await db.query('select tenant_id from lake.principals where issuer=$1 and subject=$2', [issuer, id.subject])
).rows[0]
const tenantId = existing?.tenant_id ?? randomUUID()
if (!existing) {
  await bootstrap(db, id, { ...id, tenantId, name: 'Context Lake' })
}
const actorId = (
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
    'postgres://' + user + ':' + password + '@postgres/' + database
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
// Isolated login for local PDI verification. Neither the API role nor the
// crawler receives permission to insert developer decisions.
const verifierPassword = randomBytes(32).toString('hex')
if (!(await db.query("select from pg_roles where rolname='local_pdi_verifier'")).rowCount)
  await db.query('create role local_pdi_verifier login noinherit')
await db.query("alter role local_pdi_verifier password '" + verifierPassword + "'")
await db.query(`
  grant usage on schema lake to local_pdi_verifier;
  grant select(tenant_id,authz_version),update(authz_version) on lake.tenants to local_pdi_verifier;
  grant select on lake.sources,lake.streams,lake.heads,lake.connections,lake.source_grants,
    lake.memberships,lake.source_epochs,lake.source_connections,lake.principals to local_pdi_verifier;
  grant select (tenant_id,source_id,epoch,resource_id,external_id) on lake.resources to local_pdi_verifier;
  grant select (tenant_id,source_id,epoch,resource_id,version_id,state,native_version,valid_from,valid_to)
    on lake.resource_versions to local_pdi_verifier;
  grant update(developer_required) on lake.sources to local_pdi_verifier;
  grant select,insert,delete,update(revoked) on lake.developer_access to local_pdi_verifier;
  grant insert on lake.developer_fields,lake.developer_work to local_pdi_verifier;
`)
const verifierPool = new pg.Pool({ host: 'postgres', database, user: 'local_pdi_verifier',
  password: verifierPassword, max: 1, statement_timeout: 15000 })
verifierPool.on('error', () => console.warn('verifier_pool_error'))
await db.end()
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
await writeFile('/run/login/key', privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
await writeFile('/run/login/tenant', tenantId, { mode: 0o600 })
const actor = { tenantId, actorId }
await chmod('/private', 0o700)
Object.assign(process.env, {
  OIDC_ISSUER: issuer,
  OIDC_AUDIENCE: 'lake',
  OIDC_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
  OBJECT_ROOT: '/private',
  DOCUMENT_ACTOR: JSON.stringify(actor),
  LAKE_V1_ONLY: 'true',
  LAKE_BIND_HOST: '0.0.0.0',
  PORT: '8080',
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
const settings = '/private/servicenow.json'
const config: Pick<Config, 'instances' | 'confirmedDeletes'> & { origins?: Record<string, string> } =
  !test && existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : { instances: [] }
const trusted = {
  ...config.origins,
  ...Object.fromEntries(config.instances.map((i) => [i.origin, i.container])),
}
process.env.CONNECTION_ORIGINS = JSON.stringify(trusted)
const local = localSnow(
  actor,
  await masterKey('/private', !!rows.length),
  rows,
  new Map(Object.entries(trusted)),
  test ? async () => ['8.8.8.8'] : undefined,
  test ? () => offlineWire : undefined,
  extra,
)
local.personal = personalVerifier(verifierPool, actor, local.instances, test ? () => offlineWire : undefined)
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
serve(false, undefined, local)
process.env.PORT = '8081'
serve(true, {
  actor,
  environment: environment(
    { ...config, actor, local, vaultRoot: '/private/vault' },
    '/private',
    undefined,
    test ? () => offlineWire : undefined,
  ),
  eventKey: () => {
    throw Error('unsupported')
  },
})
