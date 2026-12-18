import type { Sql } from '../db/transaction.js'
import { resolveIdentity, counter, type SourceEpoch } from './identity.js'
import { setAccess, type Policy } from './access.js'
import type { Change } from './normalize.js'
import { instant } from './validate.js'

// Called by core in the transaction owning the revision. Do not swallow write failures.
export async function appendVersion(
  db: Sql,
  source: SourceEpoch,
  revision: string,
  change: Change,
  policy?: Policy,
) {
  counter(revision)
  if (change.op === 'unavailable') throw new Error('recheck_required')
  const b = change.binding
  if (b) {
    if (!b.complete) throw new Error('incomplete')
    if (b.sourceId !== source.sourceId || b.epoch !== source.epoch) throw new Error('scope_changed')
    const match = await db.query(
      `select 1 from lake.source_connections sc
      join lake.connections c using(tenant_id,connection_id,permission_domain)
      where tenant_id=$1 and source_id=$2 and connection_id=$3 and permission_domain=$4
        and c.config_version=$5 and c.verified_version=c.config_version and c.verified_until>clock_timestamp()`,
      [b.tenantId, b.sourceId, b.connectionId, b.accessDomainId, b.configVersion],
    )
    if (!match.rows.length) throw new Error('scope_changed')
  }
  const isLive = change.op === 'upsert'
  if (
    isLive &&
    (policy?.state !== 'verified' || !(instant(policy.validUntil) <= instant(change.access.validUntil)))
  )
    throw new Error('unverified_access')
  const approved = await db.query(
    `select 1 from lake.sources s,jsonb_array_elements(s.selection) part
    where source_id=$1 and status='active' and part->>'partition'=$2
    and (part->'fields') ?& $3::text[] and (s.provider='file')=$4`,
    [source.sourceId, change.evidence?.partition, isLive ? Object.keys(change.fields) : [], !b],
  )
  if (!approved.rows.length) throw new Error('scope_changed')
  const resourceId = await resolveIdentity(db, source, change.key, revision, isLive)
  const { sourceId, epoch } = source
  const ref = { sourceId, epoch, resourceId }
  const args = [sourceId, epoch, resourceId, revision]
  const previous = await db.query<{ valid_from: string }>(
    `select valid_from from lake.resource_versions
    where source_id=$1 and epoch=$2 and resource_id=$3 and valid_to is null`,
    args.slice(0, 3),
  )
  if (previous.rows.length && BigInt(previous.rows[0].valid_from) >= BigInt(revision))
    throw new Error('stale_revision')
  let effective: Policy = { state: 'blocked' }
  if (isLive && policy?.state === 'verified') {
    const readers = Object.fromEntries(
      Object.entries(policy.readers).map(([actor, fields]) => [
        actor,
        fields.filter((field) => Object.hasOwn(change.fields, field)),
      ]),
    )
    effective = { ...policy, readers }
  }
  const aclVersion = await setAccess(db, ref, effective)
  if (previous.rows.length)
    await db.query(
      `update lake.resource_versions set valid_to=$4
    where source_id=$1 and epoch=$2 and resource_id=$3 and valid_to is null`,
      args,
    )
  const { record, metadata, links, input, acl } = change.hashes
  const saved = await db.query<{ version_id: string }>(
    `insert into lake.resource_versions
    (tenant_id,source_id,epoch,resource_id,valid_from,state,native_version,observed_at,evidence,
     record_hash,metadata_hash,link_hash,input_hash,acl_hash,acl_version,attributes,deletion_proof)
    values (current_setting('lake.tenant_id')::uuid,$1,$2,$3,$4,$5,$6,$7,$8,decode($9,'hex'),
      decode($10,'hex'),decode($11,'hex'),decode($12,'hex'),decode($13,'hex'),$14,$15,$16)
    returning version_id`,
    [
      ...args,
      isLive ? 'live' : 'tombstone',
      change.proof.nativeVersion,
      change.proof.observedAt,
      JSON.stringify(change.evidence),
      record,
      metadata,
      links,
      input,
      acl,
      aclVersion,
      JSON.stringify(isLive ? change.fields : {}),
      isLive ? null : change.deletionProof,
    ],
  )
  const versionId = saved.rows[0].version_id
  for (const [field, value] of Object.entries(change.aliases))
    await db.query(
      `insert into lake.aliases values(current_setting('lake.tenant_id')::uuid,
      $1,$2,$3,$4,$5,$6,$7,'1')`,
      [sourceId, epoch, resourceId, versionId, field, value.normalize('NFC'), value],
    )
  if (!isLive)
    await db.query(
      `update lake.resources set retired_at=$4
    where source_id=$1 and epoch=$2 and resource_id=$3`,
      args,
    )
  return { ...ref, versionId }
}
