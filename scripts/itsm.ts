import { render } from './itsm-view.ts'
import pg from 'pg'
import { parseEnv } from 'node:util'
import { resolve4 } from 'node:dns/promises'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { migrate } from '../src/db/migrate.ts'
import { inTransaction } from '../src/db/transaction.ts'
import { grant } from '../src/auth/authorize.ts'
import { bind, preview, approve, requestProbe, hash, check } from '../src/connections/manage.ts'
import { probeNext } from '../src/connections/discover.ts'
import { runNext, type Transaction } from '../src/sync/scan.ts'
import { defaults } from '../src/sync/lease.ts'
import { refresh } from '../src/sync/inbox.ts'
import { httpsWire } from '../src/connectors/servicenow/client.ts'
import { environment } from '../src/connectors/servicenow/runtime.ts'
import type { Rule, Instance } from '../src/connectors/servicenow/adapter.ts'
import { devTransport } from '../src/connectors/servicenow/itsm.ts'
import { rebuild } from '../src/graph/rebuild.ts'
import { localStore } from '../src/storage/local.ts'
import { snapshot } from '../src/graph/visibility.ts'

const dir = resolve('.itsm/private')
const mode = process.argv[2] ?? 'sync'
let step = 'startup'
async function main() {
  check(
    ['check-related', 'related', 'sync', 'status', 'full', 'tick', 'graph', 'rebuild'].includes(mode) &&
      !process.env.S3_BUCKET,
  )
  const db = new pg.Client({
    host: resolve('.itsm/pg'),
    user: 'postgres',
    database: 'postgres',
    password: await readFile(dir + '/key', 'utf8'),
  })
  await db.connect()
  try {
    check((await db.query('select pg_try_advisory_lock(920871) ok')).rows[0].ok)
    await migrate({ query: db.query.bind(db), exec: (sql) => db.query(sql) })
    const statePath = dir + '/identity.json'
    type State = {
      tenantId: string
      actorId: string
      domain: string
      workspace: string
      connection: string
      origin: string
      validUntil: string
      source?: string
      includes?: string[]
      rules?: Rule[]
    }
    let state: State | undefined
    try {
      state = JSON.parse(await readFile(statePath, 'utf8'))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    async function save() {
      await writeFile(statePath, JSON.stringify(state), { mode: 0o600 })
    }
    if (['check-related', 'related', 'sync', 'full', 'tick'].includes(mode)) {
      const env = { ...parseEnv(await readFile('.env', 'utf8')), ...process.env }
      const origin = env.PDI_DEV_ORIGIN?.replace(/\/$/, '') ?? ''
      check(/^https:\/\/dev[0-9]+\.service-now\.com$/.test(origin) && (!state || state.origin === origin))
      const pins = await resolve4(new URL(origin).hostname)
      const send = httpsWire(origin, pins)

      const container = 'itsm-dev'
      if (!state) {
        check(!['related', 'check-related'].includes(mode))
        step = 'setup'
        const tenantId = randomUUID(),
          actorId = randomUUID(),
          domain = randomUUID(),
          workspace = randomUUID()
        const connection = await inTransaction(db, { tenantId, actorId }, async (q) => {
          await q.query('insert into lake.tenants(tenant_id,name) values ($1,$2)', [tenantId, 'ITSM DEV'])
          await q.query(
            "insert into lake.principals(tenant_id,principal_id,issuer,subject,administrator) values($1,$2,'local-itsm','dev',true)",
            [tenantId, actorId],
          )
          await q.query('insert into lake.workspaces values($1,$2,$3)', [tenantId, workspace, 'ITSM'])
          await q.query('insert into lake.memberships values($1,$2,$3)', [tenantId, workspace, actorId])
          await q.query('set local role lake_control')
          return (
            await bind(
              q,
              {
                name: 'ITSM DEV',
                provider: 'servicenow',
                base_url: origin,
                auth_type: 'oauth_client_credentials',
                secret_ref: 'vault://' + tenantId + '/dev-env',
                access_domain_id: domain,
              },
              new Map([[origin, container]]),
            )
          ).connection_id
        })
        state = {
          tenantId,
          actorId,
          domain,
          workspace,
          connection,
          origin,
          validUntil: new Date(Date.now() + 30 * 86400000).toISOString(),
        }
        await save()
      }
      const { tenantId, actorId, domain, workspace, connection, validUntil } = state
      const actor = { tenantId, actorId }
      const worker: Transaction = (fn) =>
        inTransaction(db, actor, async (q) => {
          await q.query('set local role lake_worker')
          return fn(q)
        })
      const control: Transaction = (fn) =>
        inTransaction(db, actor, async (q) => {
          await q.query('set local role lake_control')
          return fn(q)
        })
      const root = dir + '/objects'
      await mkdir(root, { mode: 0o700, recursive: true })
      let includes = state.includes ?? []
      const related = mode === 'related' || mode === 'check-related'
      if (related) {
        step = 'dependency selection'
        check(state.source)
        // Only static calls from the approved core rules. Never use user text as query syntax.
        const source = state.source
        const names = await worker((q) =>
          q.query<{ name: string }>(
            `select distinct substr(g.term,9) as name from lake.graph_refs g
      join lake.graph_versions v using(tenant_id,source_id,epoch,resource_id,version_id)
      join lake.resources r using(tenant_id,source_id,epoch,resource_id)
      join lake.streams s using(tenant_id,source_id,epoch)
      where g.source_id=$1 and s.stage='complete' and v.active and g.relation='calls'
      and g.namespace='local' and g.method='ast' and r.kind<>'script_include' and g.term like 'include/%'
      order by name`,
            [source],
          ),
        )
        check(names.rows.length)
        includes = names.rows.map((r) => r.name)
        console.log('Direct call names', includes.length)
      }
      const dev = devTransport(send, env.PDI_DEV_USERNAME ?? '', env.PDI_DEV_PASSWORD ?? '', includes)
      if (mode === 'check-related') {
        step = 'inventory sys_script_include'
        const plan = dev.plans.find((p) => p.partition === 'sys_script_include')!
        check((await dev.inspect(plan)).rule)
        console.log('Script Include canary verified', { requests: dev.stats.requests })
        return
      }
      const rules: Rule[] = []
      for (const p of dev.plans) {
        step = 'inventory ' + p.partition
        const { rule, count } = await dev.inspect(p)
        console.log(p.partition, count ?? 'canary verified')
        if (rule) rules.push(rule)
      }
      if (state.rules && !related) check(hash(state.rules) === hash(rules))
      else if (!state.rules) {
        state.rules = rules
        await save()
      }
      const readers = { [actorId]: rules.flatMap((r) => r.fields.map((f) => r.partition + '.' + f)) }
      const instance: Instance = {
        tenant: tenantId,
        connection,
        origin,
        domain,
        version: '1',
        container,
        addresses: [],
        ref: 'vault://' + tenantId + '/dev-env',
        validUntil,
        rules,
        readers,
        delta: true,
      }
      const runtime = environment(
        { actor, vaultRoot: '', instances: [instance] },
        root,
        undefined,
        () => send,
        Date.now,
        {
          get: dev.get,
          version: hash(['itsm-core', dev.plans.map((p) => [p.partition, p.query]), env.PDI_DEV_USERNAME]),
        },
      )
      step = 'probe'
      async function probe(kind: 'test' | 'discover') {
        await control((q) => requestProbe(q, connection, kind))
        const r = await worker((q) => probeNext(q, runtime))
        check(r?.ok)
        return r
      }
      await probe('test')
      if (!state.source || related) {
        step = 'discovery'
        const d = await probe('discover')
        check(d.discovery_id)
        const proposal = {
          connection_id: connection,
          discovery_id: String(d.discovery_id),
          selection: rules.map(({ partition, fields }) => ({ partition, fields })),
          interval_ms: 2850000,
        }
        step = 'approval'
        state.source = await control(async (q) => {
          const plan = await preview(q, proposal)
          const { source_id } = await approve(
            q,
            proposal,
            plan.fingerprint,
            workspace,
            'ITSM Core',
            Date.now(),
          )
          await grant(q, { domain, source: source_id, workspace }, actorId, 'read', null)
          return source_id
        })
        state.includes = includes
        state.rules = rules
        await save()
      } else if (mode !== 'tick') {
        step = 'enqueue'
        const source = state.source
        const current = (await db.query('select stage from lake.streams where source_id=$1', [source]))
          .rows[0]
        if (current.stage === 'failed' || mode === 'full')
          await worker((q) =>
            q.query(
              "update lake.streams set stage='queued',attempt=0,due=0,force_full=true where source_id=$1 and stage='failed'",
              [source],
            ),
          )
        if (current.stage === 'complete')
          await control((q) =>
            refresh(q, { source, domain, workspace }, Date.now(), undefined, mode === 'full'),
          )
      }
      step = 'sync'
      const result = await runNext(worker, runtime, {
        ...defaults,
        job: { requests: 240, bytes: 64 * 1024 * 1024, ms: 285000 },
      })
      console.log('DEV', result ?? 'idle', { ...dev.stats })
      if (result && result !== 'complete') process.exitCode = 1
    }
    check(state)
    const { tenantId, actorId, workspace, source } = state
    if (mode === 'rebuild') {
      step = 'rebuild'
      check(source)
      await inTransaction(db, { tenantId, actorId }, async (q) => {
        await q.query('set local role lake_worker')
        const { epoch, revision } = (
          await q.query(
            'select epoch,revision from lake.heads where source_id=$1 order by epoch desc limit 1',
            [source],
          )
        ).rows[0]
        console.log(
          'indexed',
          await rebuild(
            q,
            { sourceId: source, epoch: String(epoch) },
            String(revision),
            localStore(dir + '/objects'),
          ),
        )
      })
    }
    if (mode === 'graph') {
      step = 'snapshot'
      const graph = await inTransaction(db, { tenantId, actorId }, async (q) => {
        await q.query('set local role lake_api')
        return snapshot(q, workspace)
      })
      check(!graph.limited && graph.nodes.length)
      console.log({ nodes: graph.nodes.length, edges: graph.edges.length, gaps: graph.gaps.length })
      await writeFile(dir + '/graph.json', JSON.stringify(graph), { mode: 0o600 })
      await render(graph)
    }
    const rows = (
      await db.query(
        `select p.partition,p.coverage,(select count(*) from jsonb_object_keys(p.manifest)) as records,p.checkpoint->>'coveredThrough' as checkpoint
 from lake.sync_parts p join lake.streams s using(tenant_id,source_id,epoch) where p.source_id=$1 order by p.partition`,
        [source],
      )
    ).rows
    const stream = (
      await db.query(
        'select stage,fault,generation,revision from lake.streams left join lake.heads using(tenant_id,source_id,epoch) where source_id=$1',
        [source],
      )
    ).rows[0]
    console.table(rows)
    console.log(stream)
    const versions = (
      await db.query(
        'select count(*) as versions from lake.resource_versions join lake.streams using(tenant_id,source_id,epoch) where source_id=$1',
        [source],
      )
    ).rows[0]
    console.log(versions)
    await mkdir('artifacts/p3', { recursive: true })
    await writeFile(
      'artifacts/p3/itsm-' + mode + '.json',
      JSON.stringify({ at: new Date().toISOString(), stream, versions, rows }, null, 2),
    )
  } finally {
    await db.end()
  }
}
main().catch((e) => {
  console.error('ITSM DEV failed:', step, e.code ?? e.name)
  process.exitCode = 1
})
