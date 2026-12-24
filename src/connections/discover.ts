import type { Sql } from '../db/transaction.ts'
import { createDiscovery, type Core } from '../connectors/sdk.ts'
import type { Registration } from '../connectors/registry.ts'
import { allowed, check, hash, type Catalog, type OriginPolicy } from './manage.ts'
import { audit } from '../telemetry/audit.ts'

export type Connection = {
  tenant_id: string
  connection_id: string
  config_version: string
  permission_domain: string
  origin: string
  external_container_id: string
  secret_ref: string
  probe_hash: string | null
  provider: string
}
export type Environment = {
  origins: OriginPolicy
  clock: Core['clock']
  // Trusted module owns transport. Never follow redirects. Resolve the exact pinned origin only.
  open(
    binding: {
      origin: string
      tenant: string
      connection: string
      version: string
      ref: string
      redirect: 'error'
    },
    budget?: WireBudget,
  ): Promise<Registration>
  catalog: Catalog
  scopedCatalog?:(id:string)=>Catalog
}
export type WireBudget = { includes?:string[]; before: () => Promise<number>; charge: (bytes: number) => void }
export async function open(c: Connection, env: Environment, budget?: WireBudget) {
  const { origin, container } = allowed(c.origin, env.origins)
  check(container === c.external_container_id && c.secret_ref.startsWith('vault://' + c.tenant_id + '/'))
  const entry = await env.open(
    {
      origin,
      tenant: c.tenant_id,
      connection: c.connection_id,
      version: c.config_version,
      ref: c.secret_ref,
      redirect: 'error',
    },
    budget,
  )
  check(entry.adapter.provider === c.provider)
  return entry
}
export function pin(entry: Registration, digest: string) {
  return hash([entry.implementation, entry.normalization, digest, entry.adapter.capabilities])
}
// Run on a tenant-scoped worker transaction. Only probe and metadata methods are reachable here.
export async function probeNext(db: Sql, env: Environment) {
  const c = (
    await db.query<
      Connection & { operation_id: string; kind: string }
    >(`select c.*,p.operation_id,p.kind from lake.probes p join lake.connections c using(tenant_id,connection_id,config_version)
 where p.state='queued' and c.state<>'removed' order by p.operation_id limit 1 for update of c,p skip locked`)
  ).rows[0]
  if (!c) return
  c.config_version = String(c.config_version)
  const test = c.kind === 'test'
  let catalog: Catalog = [],
    proof = '',
    events = false,
    ok = false
  const unavailable: { partition: string; status: string; fields: string[] }[] = []
  try {
    const entry = await open(c, env)
    const sdk = createDiscovery(
      entry,
      {
        tenantId: c.tenant_id,
        connectionId: c.connection_id,
        configVersion: c.config_version,
        accessDomainId: c.permission_domain,
        // Discovery checks each ServiceNow table sequentially. Keep the short single-probe limit.
        deadlineMs: env.clock.now() + (!test && c.provider === 'servicenow' ? 120_000 : 10_000),
        maxBytes: 262144,
        maxRows: 100,
        signal: new AbortController().signal,
      },
      { clock: env.clock, current: () => true },
    )
    const probe = await sdk.probe()
    check(probe.containerId === c.external_container_id)
    proof = pin(entry, probe.scopeDigest)
    events = entry.adapter.capabilities.events
    if (!test) {
      check(c.probe_hash === proof)
      for await (const part of sdk.discover()) {
        const rule = (env.scopedCatalog?.(c.connection_id)??env.catalog).find((r) => r.partition === part.partition)
        if (!rule) continue
        if (part.status !== 'available') {
          unavailable.push({ partition: rule.partition, status: part.status, fields: [] })
          continue
        }
        const fields = rule.fields.filter((f) => part.fields.includes(f))
        if (fields.length) catalog.push({ ...rule, fields, estimatedRows: part.estimatedRows })
      }
    }
    ok = true
  } catch {
    /* Connection errors never cross the worker boundary. */
  }
  let discovery = null
  if (test || !ok) {
    await db.query(
      `update lake.connections set verified_version=case when $2 then config_version end,
 verified_until=case when $2 then clock_timestamp()+interval '1 day' end,state=case when $2 then 'verified' else 'failed' end,probe_hash=$3,events=$4 where connection_id=$1`,
      [c.connection_id, ok, ok ? proof : null, ok && events],
    )
  } else {
    discovery = (
      await db.query(
        `insert into lake.discovery(tenant_id,connection_id,config_version,probe_hash,catalog,expires_at,unavailable,discovery_id)
 select tenant_id,connection_id,config_version,probe_hash,$2,least(verified_until,clock_timestamp()+interval '15 minutes'),$3,$4
 from lake.connections where connection_id=$1 and verified_version=config_version and verified_until>clock_timestamp() returning discovery_id`,
        [c.connection_id, JSON.stringify(catalog), JSON.stringify(unavailable), c.operation_id],
      )
    ).rows[0]?.discovery_id
    ok = !!discovery
  }
  await db.query('update lake.probes set state=$2,discovery_id=$3 where operation_id=$1', [
    c.operation_id,
    ok ? 'complete' : 'failed',
    discovery,
  ])
  await audit(db, c.connection_id, test ? 'probe' : 'discover', ok)
  return { operation_id: c.operation_id, ok, discovery_id: discovery }
}
