import { randomUUID, createHash } from 'node:crypto'
import type { Sql } from '../db/transaction.ts'
import { requireAdmin, bump } from '../admin/memberships.ts'
import { audit } from '../telemetry/audit.ts'
import { registerSource } from '../sources/registry.ts'
import { canonicalSelection, type Selection } from '../sources/identity.ts'

export function check(ok: unknown): asserts ok {
  if (!ok) throw Error('invalid_scope')
}
export function hash(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}
export type OriginPolicy = ReadonlyMap<string, string> // trusted exact HTTPS origin -> expected instance
export function allowed(origin: string, origins: OriginPolicy) {
  check(typeof origin === 'string' && /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\/?$/.test(origin))
  const url = new URL(origin)
  check(url.origin === origin.replace(/\/$/, '') && !/\.\d+$/.test(url.hostname))
  const container = origins.get(url.origin)
  check(container)
  return { origin: url.origin, container }
}
function credential(tenant: string, ref: string) {
  check(
    typeof ref === 'string' &&
      ref.startsWith('vault://' + tenant + '/') &&
      /^[a-zA-Z0-9_-]{1,160}$/.test(ref.slice(tenant.length + 9)),
  )
}
export type Input = {
  provider: string
  name: string
  base_url: string
  auth_type: string
  secret_ref: string
  access_domain_id: string
}
export async function bind(db: Sql, input: Input, origins: OriginPolicy, local = false) {
  const tenant = await requireAdmin(db)
  const { origin, container } = allowed(input.base_url, origins)
  check(
    input.provider === 'servicenow' &&
      (input.auth_type === 'oauth_client_credentials' ||
        (local && input.auth_type === 'pdi_basic' && /^https:\/\/dev\d+\.service-now\.com$/.test(origin))) &&
      typeof input.name === 'string' &&
      input.name.trim() &&
      input.name.length <= 160,
  )
  credential(tenant, input.secret_ref)
  const connection_id = randomUUID()
  await db.query(
    `insert into lake.connections(tenant_id,connection_id,provider,permission_domain,external_container_id,secret_ref,config_version,origin,name)
 values ($1,$2,$3,$4,$5,$6,1,$7,$8)`,
    [
      tenant,
      connection_id,
      input.provider,
      input.access_domain_id,
      container,
      input.secret_ref,
      origin,
      input.name,
    ],
  )
  await audit(db, connection_id, 'bind')
  return { connection_id, config_version: '1', status: 'pending' }
}
export const canManage = `exists(select from lake.actions g join lake.memberships m using(tenant_id,workspace_id,principal_id)
 join lake.streams t using(tenant_id,source_id) where t.connection_id=c.connection_id and g.action='manage_connection'
 and m.principal_id=current_setting('lake.actor_id')::uuid and (m.expires_at is null or m.expires_at>clock_timestamp())
 and (g.expires_at is null or g.expires_at>clock_timestamp()))`
async function manager(db: Sql, id: string) {
  const tenant = (await db.query<{ tenant_id: string }>('select tenant_id from lake.tenants for update'))
    .rows[0]
  const ok = await db.query(
    `select from lake.connections c join lake.principals p using(tenant_id)
 where c.connection_id=$1 and p.principal_id=current_setting('lake.actor_id')::uuid and not p.locked
 and (p.administrator or ${canManage})`,
    [id],
  )
  if (!tenant || !ok.rows.length) throw Error('forbidden')
  return tenant.tenant_id
}
export async function changeConnection(
  db: Sql,
  id: string,
  action: 'rotate' | 'pause' | 'remove',
  secret?: string,
) {
  const tenant = await manager(db, id)
  if (action === 'rotate') credential(tenant, secret!)
  else check(secret === undefined)
  const result = await db.query(
    `update lake.connections set config_version=config_version+1,verified_version=null,verified_until=null,state=$2,events=false,probe_hash=null
 ${action === 'rotate' ? ',secret_ref=$3' : ''}
 where connection_id=$1 and origin is not null and state<>'removed' returning config_version,state as status`,
    [
      id,
      { rotate: 'pending', pause: 'paused', remove: 'removed' }[action],
      ...(action === 'rotate' ? [secret] : []),
    ],
  )
  check(result.rows.length)
  await db.query("update lake.probes set state='cancelled' where connection_id=$1 and state='queued'", [id])
  await db.query(
    "update lake.streams set stage='cancelled',lease_until=null,generation=generation+1 where connection_id=$1",
    [id],
  )
  await db.query('update lake.reservations set settled=true where connection_id=$1 and not settled', [id])
  await bump(db)
  await audit(db, id, action)
  return result.rows[0]
}
export async function requestProbe(db: Sql, id: string, kind: 'test' | 'discover') {
  const tenant = await manager(db, id)
  const c = (
    await db.query(
      `select config_version from lake.connections where connection_id=$1 and origin is not null and state<>'removed'
 and ($2='test' or (verified_version=config_version and verified_until>clock_timestamp())) for update`,
      [id, kind],
    )
  ).rows[0]
  check(c)
  await db.query(
    'insert into lake.probes(tenant_id,connection_id,config_version,kind) values($1,$2,$3,$4) on conflict do nothing',
    [tenant, id, c.config_version, kind],
  )
  return (
    await db.query(
      "select operation_id,state from lake.probes where connection_id=$1 and config_version=$2 and kind=$3 and state='queued'",
      [id, c.config_version, kind],
    )
  ).rows[0]
}
export type Proposal = {
  connection_id: string
  discovery_id: string
  selection: Selection[]
  interval_ms: number
}
export type Catalog = {
  partition: string
  fields: string[]
  filters: string[]
  estimatedRows?: number
  mandatory?: string[]
  kind: string
}[]
export async function preview(db: Sql, p: Proposal) {
  await requireAdmin(db)
  const c = (
    await db.query<{
      catalog: Catalog
      config_version: string
      probe_hash: string
      permission_domain: string
      external_container_id: string
      provider: string
    }>(
      `select d.catalog,c.config_version,c.probe_hash,c.permission_domain,c.external_container_id,c.provider
 from lake.connections c join lake.discovery d using(tenant_id,connection_id,config_version,probe_hash)
 where c.connection_id=$1 and d.discovery_id=$2 and d.expires_at>clock_timestamp()
 and c.verified_version=c.config_version and c.verified_until>clock_timestamp() for update of c`,
      [p.connection_id, p.discovery_id],
    )
  ).rows[0]
  check(c && Number.isInteger(p.interval_ms) && p.interval_ms >= 60000 && p.interval_ms <= 86400000)
  const selection = canonicalSelection(p.selection)
  const parts = selection.map((s) => {
    const part = c.catalog.find((v) => v.partition === s.partition)
    check(
      part &&
        (part.mandatory ?? []).every((f) => s.fields.includes(f)) &&
        s.fields.every((f) => part.fields.includes(f)) &&
        (part.filters.includes('itsm-core')?s.filterId==='itsm-core':!s.filterId || part.filters.includes(s.filterId)),
    )
    return { kind: part.kind, estimatedRows: part.estimatedRows ?? null }
  })
  const scope = {
    connection_id: p.connection_id,
    config_version: String(c.config_version),
    permissionDomain: c.permission_domain,
    containerId: c.external_container_id,
    provider: c.provider,
    probe: c.probe_hash,
    selection,
    interval_ms: p.interval_ms,
  }
  return {
    ...scope,
    parts,
    estimate: { minimumRequests: parts.length * 3, bytes: null },
    fingerprint: hash(scope),
  }
}
export async function approve(
  db: Sql,
  p: Proposal,
  confirmation: string,
  workspace: string | undefined,
  name: string,
  now: number,
  reset = false,
) {
  const tenant = await requireAdmin(db)
  const s = await preview(db, p)
  check(
    s.fingerprint === confirmation &&
      (workspace === undefined || workspace) &&
      typeof name === 'string' &&
      name.trim(),
  )
  const source = await registerSource(db, {
    ...s,
    name,
    workspaceId: workspace,
    connectionId: s.connection_id,
    configVersion: s.config_version,
  })
  const prior = (
    await db.query<{ connection_id: string; fingerprint: string; epoch: string }>(
      'select connection_id,fingerprint,epoch from lake.streams where source_id=$1 for update',
      [source],
    )
  ).rows[0]
  if (prior) {
    check(prior.connection_id === p.connection_id)
    if (prior.fingerprint === confirmation && !reset) return { source_id: source, epoch: prior.epoch }
  }
  const epoch = prior ? String(BigInt(prior.epoch) + 1n) : '1'
  if (prior) {
    await db.query('insert into lake.source_epochs values($1,$2,$3)', [tenant, source, epoch])
    await db.query('update lake.reservations set settled=true where source_id=$1 and not settled', [source])
  }
  await db.query("update lake.sources set status='active' where source_id=$1", [source])
  await db.query(
    `insert into lake.streams(tenant_id,source_id,epoch,connection_id,config_version,probe_hash,fingerprint,approved_by,interval_ms,next_due,reconcile_at)
 values($1,$2,$3,$4,$5,$6,$7,current_setting('lake.actor_id')::uuid,$8,$9,$10)
 on conflict(tenant_id,source_id) do update set epoch=excluded.epoch,config_version=excluded.config_version,probe_hash=excluded.probe_hash,
 fingerprint=excluded.fingerprint,approved_by=excluded.approved_by,interval_ms=excluded.interval_ms,next_due=excluded.next_due,reconcile_at=excluded.reconcile_at,
 generation=lake.streams.generation+1,lease_until=null,stage='queued',fault=null,due=0,attempt=0,received=1,finished=0,force_full=true,requested_id=null`,
    [
      tenant,
      source,
      epoch,
      p.connection_id,
      s.config_version,
      s.probe,
      confirmation,
      p.interval_ms,
      now + p.interval_ms,
      now + 86400000,
    ],
  )
  for (const v of s.selection)
    await db.query(
      'insert into lake.sync_parts(tenant_id,source_id,epoch,partition,fingerprint) values($1,$2,$3,$4,$5)',
      [tenant, source, epoch, v.partition, confirmation],
    )
  await audit(db, source, 'approve')
  return { source_id: source, epoch }
}

export function origins() {
  const map: Record<string, string> = JSON.parse(process.env.CONNECTION_ORIGINS ?? '{}')
  return new Map(Object.entries(map))
}
