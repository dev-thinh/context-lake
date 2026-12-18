import type { Sql } from '../db/transaction.js'
import { canonicalSelection, selectorKey, type Selection } from './identity.js'

export type SourceSpec = {
  name: string
  provider: string
  containerId: string
  permissionDomain: string
  selection: readonly Selection[]
  workspaceId?: string
  connectionId?: string
  configVersion?: string
}

// Core only. Call inside the authorized transaction with a verified discovery selection.
export async function registerSource(db: Sql, spec: SourceSpec): Promise<string> {
  const {
    provider,
    containerId,
    permissionDomain,
    selection,
    connectionId,
    configVersion,
    workspaceId,
    name,
  } = spec
  if (![name, provider, containerId, permissionDomain].every((s) => typeof s === 'string' && s.trim()))
    throw new Error('invalid_source')
  const ctx = await db.query<{ tenant: string }>("select current_setting('lake.tenant_id')::uuid as tenant")
  const args = [ctx.rows[0].tenant, provider, containerId, permissionDomain]
  if (provider === 'file') {
    if (connectionId !== undefined || configVersion !== undefined) throw new Error('local_only')
  } else {
    if (!connectionId || !configVersion) throw new Error('connection_required')
    const verified = await db.query(
      `select 1 from lake.connections
      where tenant_id=$1 and provider=$2 and external_container_id=$3 and permission_domain=$4
        and connection_id=$5 and config_version=$6 and verified_version=config_version
        and verified_until>clock_timestamp()`,
      [...args, connectionId, configVersion],
    )
    if (!verified.rows.length) throw new Error('connection_unverified')
  }
  const identity = [...args, selectorKey(selection)]
  const inserted = await db.query<{ source_id: string }>(
    `insert into lake.sources
    (tenant_id,provider,external_container_id,permission_domain,selector_key,selection,name)
    values ($1,$2,$3,$4,decode($5,'hex'),$6,$7) on conflict do nothing returning source_id`,
    [...identity, JSON.stringify(canonicalSelection(selection)), name],
  )
  const sourceId =
    inserted.rows[0]?.source_id ??
    (
      await db.query<{ source_id: string }>(
        `
    select source_id from lake.sources where tenant_id=$1 and provider=$2 and external_container_id=$3
      and permission_domain=$4 and selector_key=decode($5,'hex') and status in ('pending','active')`,
        identity,
      )
    ).rows[0]?.source_id
  if (!sourceId) throw new Error('source_unavailable')
  await db.query('insert into lake.source_epochs values ($1,$2,1) on conflict do nothing', [
    args[0],
    sourceId,
  ])
  if (connectionId)
    await db.query(
      `insert into lake.source_connections values ($1,$5,$6,$2,$4,$3)
    on conflict do nothing`,
      [...args, sourceId, connectionId],
    )
  if (workspaceId)
    await db.query('insert into lake.workspace_sources values ($1,$2,$3) on conflict do nothing', [
      args[0],
      workspaceId,
      sourceId,
    ])
  return sourceId
}
