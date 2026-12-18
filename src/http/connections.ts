import type { Sql } from '../db/transaction.ts'
import { requireAdmin } from '../admin/memberships.ts'
import {
  bind,
  changeConnection,
  requestProbe,
  check,
  preview,
  approve,
  type Proposal,
  type Input,
} from '../connections/manage.ts'
import { cancel, refresh } from '../sync/inbox.ts'

export function origins() {
  const map: Record<string, string> = JSON.parse(process.env.CONNECTION_ORIGINS ?? '{}')
  return new Map(Object.entries(map))
}
export async function operations(db: Sql, route: string, body: Record<string, unknown>) {
  const exact = (...names: string[]) =>
    check(names.length === Object.keys(body).length && names.every((k) => Object.hasOwn(body, k)))
  const text = (name: string) => {
    const v = body[name]
    check(typeof v === 'string' && v.trim())
    return v
  }
  const match =
    /^(POST|GET|PATCH|DELETE) \/(connections|discoveries|sources|operations)(?:\/([a-f0-9-]{36}))?(?:\/([a-z]+))?$/.exec(
      route,
    )
  check(match)
  const [, method, type, id, action] = match
  const now = Date.now()
  if (type === 'sources' && id && method === 'POST' && (action === 'sync' || action === 'refresh')) {
    exact('workspace_id', 'access_domain_id', ...(body.external_id !== undefined ? ['external_id'] : []))
    await refresh(
      db,
      { source: id, workspace: text('workspace_id'), domain: text('access_domain_id') },
      now,
      body.external_id === undefined ? undefined : text('external_id'),
      action === 'sync',
    )
    return { operation_id: id }
  }
  await requireAdmin(db)
  if (route === 'POST /connections') {
    exact('name', 'provider', 'base_url', 'auth_type', 'secret_ref', 'access_domain_id')
    return bind(db, body as Input, origins())
  }
  if (type === 'connections' && method === 'GET' && !action) {
    exact()
    const rows = (
      await db.query(
        `select connection_id,config_version,state as status from lake.connections where origin is not null and ($1::uuid is null or connection_id=$1)`,
        [id ?? null],
      )
    ).rows
    if (!id) return { items: rows }
    check(rows.length)
    return rows[0]
  }
  if (type === 'connections' && id) {
    if (method === 'PATCH' && !action) {
      exact('secret_ref')
      return changeConnection(db, id, 'rotate', text('secret_ref'))
    }
    exact()
    if (method === 'DELETE' && !action) return changeConnection(db, id, 'remove')
    if (method === 'POST' && action === 'pause') return changeConnection(db, id, 'pause')
    if (method === 'POST' && (action === 'test' || action === 'discover')) return requestProbe(db, id, action)
  }
  if (method === 'GET' && type === 'discoveries' && id && !action) {
    exact()
    const row = (
      await db.query(
        `select discovery_id,connection_id,config_version,catalog,expires_at from lake.discovery d join lake.connections c using(tenant_id,connection_id,config_version,probe_hash) where discovery_id=$1 and expires_at>clock_timestamp() and verified_until>clock_timestamp()`,
        [id],
      )
    ).rows[0]
    check(row)
    return row
  }
  if (route === 'POST /sources/preview' || route === 'POST /sources') {
    const create = route === 'POST /sources'
    exact(
      'connection_id',
      'discovery_id',
      'selection',
      'interval_ms',
      ...(create ? ['workspace_id', 'name', 'fingerprint'] : []),
    )
    check(
      Array.isArray(body.selection) &&
        body.selection.every(
          (v) => v && Object.keys(v).every((k) => ['partition', 'fields', 'filterId'].includes(k)),
        ),
    )
    const proposal = body as Proposal
    if (!create) return preview(db, proposal)
    return approve(db, proposal, text('fingerprint'), text('workspace_id'), text('name'), now)
  }
  if ((type === 'operations' && id) || (type === 'sources' && id && action === 'status')) {
    exact()
    if (method === 'POST' && action === 'cancel') {
      await cancel(db, id)
      return { stage: 'cancelled' }
    }
    if (method === 'POST' && action === 'retry') {
      const r = await db.query(
        `update lake.streams set stage='queued',attempt=0,force_full=true,requested_id=null
 where source_id=$1 and stage in ('cancelled','failed') and exists(select from lake.connections c where c.connection_id=streams.connection_id and c.verified_version=streams.config_version and verified_until>clock_timestamp()) returning source_id`,
        [id],
      )
      check(r.rows.length)
      return { stage: 'queued' }
    }
    if (method === 'GET' && (!action || action === 'status')) {
      const probe = (
        await db.query('select operation_id,state,discovery_id from lake.probes where operation_id=$1', [id])
      ).rows[0]
      if (probe) return probe
      const row = (
        await db.query(
          `select source_id as operation_id,stage,fault,due,stage='queued' and attempt>0 as retrying,
 jsonb_agg(jsonb_build_object('partition',partition,'coverage',coverage,'success_ms',success_ms,'pages',progress)) as parts
 from lake.streams join lake.sync_parts using(tenant_id,source_id,epoch) where source_id=$1 group by source_id,stage,fault,due,attempt`,
          [id],
        )
      ).rows[0]
      check(row)
      return row
    }
  }
  throw Error('unsupported')
}
