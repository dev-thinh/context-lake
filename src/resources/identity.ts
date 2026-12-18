import type { Sql } from '../db/transaction.js'
import type { Key } from '../sources/contract.js'

export type SourceEpoch = Readonly<{ sourceId: string; epoch: string }>
export type ResourceRef = SourceEpoch & Readonly<{ resourceId: string }>

export function counter(value: string) {
  if (!/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new Error('invalid_counter')
  return value
}

export async function resolveIdentity(
  db: Sql,
  source: SourceEpoch,
  key: Key,
  revision: string,
  create: boolean,
) {
  const args = [source.sourceId, counter(source.epoch), key.kind, key.externalId]
  // Serialize publication per source epoch, including the first insert. One lock per
  // epoch keeps lock memory bounded across large scans.
  await db.query("select pg_advisory_xact_lock(hashtextextended(current_setting('lake.tenant_id')||$1,0))", [
    JSON.stringify([source.sourceId.toLowerCase(), source.epoch]),
  ])
  const { rows } = await db.query<{ resource_id: string; retired_at: string | null }>(
    `
    select resource_id,retired_at from lake.resources
    where source_id=$1 and epoch=$2 and kind=$3 and external_id=$4
    order by retired_at desc nulls first limit 1 for update`,
    args,
  )
  const current = rows[0]
  if (current && !current.retired_at) return current.resource_id
  if (!create) throw new Error('missing_resource')
  if (current?.retired_at && BigInt(current.retired_at) >= BigInt(revision)) throw new Error('stale_revision')
  const inserted = await db.query<{ resource_id: string }>(
    `insert into lake.resources
    (tenant_id,source_id,epoch,kind,external_id) values (current_setting('lake.tenant_id')::uuid,$1,$2,$3,$4)
    returning resource_id`,
    args,
  )
  return inserted.rows[0].resource_id
}
