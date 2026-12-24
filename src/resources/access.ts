import type { Sql } from '../db/transaction.ts'
import { counter, type ResourceRef, type SourceEpoch } from './identity.ts'
import type { Row } from '../sources/contract.ts'
import { digest } from './normalize.ts'
import { instant } from './validate.ts'

// Resolved by core after grant/source verification. Adapter references never specify readers.
export type Policy =
  | { state: 'verified'; validUntil: string; readers: Readonly<Record<string, readonly string[]>> }
  | { state: 'unknown' | 'blocked' }

// Record an uncertain observation without creating an identity or a publication.
export async function blockUnavailable(
  db: Sql,
  source: SourceEpoch,
  row: Extract<Row, { op: 'unavailable' }>,
) {
  await db.query('select source_id from lake.sources where source_id=$1 for update', [source.sourceId])
  const result = await db.query<{ resource_id: string }>(
    `select resource_id from lake.resources
    where source_id=$1 and epoch=$2 and kind=$3 and external_id=$4 and retired_at is null for update`,
    [source.sourceId, counter(source.epoch), row.key.kind, row.key.externalId],
  )
  if (result.rows.length)
    await setAccess(db, { ...source, resourceId: result.rows[0].resource_id }, { state: 'unknown' })
}

export async function setAccess(db: Sql, ref: ResourceRef, policy: Policy) {
  const args = [ref.sourceId, counter(ref.epoch), ref.resourceId]
  const verified = policy.state === 'verified'
  const supplied = verified ? policy.readers : {}
  const until = verified ? policy.validUntil : null
  if (
    verified &&
    (!Number.isFinite(instant(policy.validUntil)) ||
      !Object.values(supplied).every(
        (fields) => Array.isArray(fields) && fields.every((f) => typeof f === 'string' && f),
      ))
  )
    throw new Error('invalid_policy')
  const readers = Object.fromEntries(
    Object.entries(supplied).map(([actor, fields]) => [actor, [...new Set(fields)].sort()]),
  )
  // Match the publish lock order before touching the resource or projection stamp.
  await db.query('select source_id from lake.sources where source_id=$1 for update', [ref.sourceId])
  const locked = await db.query(
    `select 1 from lake.resources where source_id=$1 and epoch=$2
    and resource_id=$3 and retired_at is null for update`,
    args,
  )
  if (!locked.rows.length) throw new Error('missing_resource')
  const latest = await db.query<{ acl_version: string }>(
    `select acl_version from (
      select * from lake.resource_acl where source_id=$1 and epoch=$2 and resource_id=$3
      order by acl_version desc limit 1
    ) current_acl where state=$4 and verified_until is not distinct from $5::timestamptz and readers=$6::jsonb`,
    [...args, policy.state, until, JSON.stringify(readers)],
  )
  if (latest.rows.length) return latest.rows[0].acl_version
  const acl = await db.query<{ acl_version: string }>(
    `insert into lake.resource_acl
    select current_setting('lake.tenant_id')::uuid,$1,$2,$3,coalesce(max(acl_version),0)+1,$4,$5,$6,decode($7,'hex')
    from lake.resource_acl where source_id=$1 and epoch=$2 and resource_id=$3 returning acl_version`,
    [...args, policy.state, until, JSON.stringify(readers), digest([policy.state, until, readers])],
  )
  await db.query(
    "update lake.tenants set authz_version=authz_version+1 where tenant_id=current_setting('lake.tenant_id')::uuid",
  )
  return acl.rows[0].acl_version
}

export async function readResource(db: Sql, ref: ResourceRef, workspaceId: string, revision?: string) {
  const result = await db.query<{ version_id: string; fields: Record<string, unknown>; aliases: string[] }>(
    'select * from lake.read_resource($1,$2,$3,$4,$5)',
    [
      workspaceId,
      ref.sourceId,
      counter(ref.epoch),
      ref.resourceId,
      revision === undefined ? null : counter(revision),
    ],
  )
  const row = result.rows[0]
  return row ? { versionId: row.version_id, fields: row.fields, aliases: row.aliases } : null
}
