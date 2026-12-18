import { contentDigest, type ObjectStore } from '../storage/contract.js'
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
  store?: ObjectStore,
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
    `select s.tenant_id from lake.sources s,jsonb_array_elements(s.selection) part
    where source_id=$1 and status='active' and part->>'partition'=$2
    and (part->'fields') ?& $3::text[] and (s.provider='file')=$4`,
    [source.sourceId, change.evidence?.partition, isLive ? Object.keys(change.fields) : [], !b],
  )
  if (!approved.rows.length) throw new Error('scope_changed')
  const resourceId = await resolveIdentity(db, source, change.key, revision, isLive)
  const { sourceId, epoch } = source
  const ref = { sourceId, epoch, resourceId }
  const args = [sourceId, epoch, resourceId, revision]
  const { record, metadata, links, input, acl } = change.hashes
  const previous = await db.query<{ version_id: string; same: boolean; published_acl: string }>(
    `select v.version_id,
       (v.record_hash=decode($4,'hex') and v.metadata_hash=decode($5,'hex')
        and v.link_hash=decode($6,'hex') and v.input_hash=decode($7,'hex')) as same,
       coalesce((select a.acl_version from lake.revision_acl a
        where a.source_id=$1 and a.epoch=$2 and a.resource_id=$3 and a.revision>=v.valid_from
        order by revision desc limit 1),v.acl_version) as published_acl
     from lake.resource_versions v
     where source_id=$1 and epoch=$2 and resource_id=$3 and valid_to is null`,
    [sourceId, epoch, resourceId, record, metadata, links, input],
  )
  const current = previous.rows[0]
  const seen = await db.query(
    `update lake.resources set last_seen_revision=$4
     where source_id=$1 and epoch=$2 and resource_id=$3 and coalesce(last_seen_revision,0)<$4
     and not exists (select from lake.resource_versions where source_id=$1 and epoch=$2
       and resource_id=$3 and valid_to is null and valid_from>=$4) returning resource_id`,
    args,
  )
  if (!seen.rows.length) throw Error('stale_revision')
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
  if (isLive && current?.same) {
    if (String(current.published_acl) !== String(aclVersion))
      await db.query(
        "insert into lake.revision_acl values(current_setting('lake.tenant_id')::uuid,$1,$2,$3,$4,$5)",
        [...args, aclVersion],
      )
    return { ...ref, versionId: current.version_id }
  }
  const attributes = isLive ? { ...change.fields } : {}
  const objects = new Map<string, string>()
  for (const name of change.objectFields) {
    if (!store) throw Error('missing_store')
    const value = attributes[name]
    if (typeof value !== 'string') throw Error('invalid_object')
    const scope = { tenant: String(approved.rows[0].tenant_id), source: sourceId, epoch }
    const bytes = Buffer.from(value)
    const expected = contentDigest(bytes)
    if ((await store.put(scope, bytes)) !== expected) throw Error('digest_mismatch')
    objects.set(name, expected)
    attributes[name] = { storage: 'object' }
  }
  if (current)
    await db.query(
      `update lake.resource_versions set valid_to=$4
    where source_id=$1 and epoch=$2 and resource_id=$3 and valid_to is null`,
      args,
    )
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
      JSON.stringify(attributes),
      isLive ? null : change.deletionProof,
    ],
  )
  const versionId = saved.rows[0].version_id
  for (const [name, hash] of objects)
    await db.query(
      "insert into lake.field_objects values(current_setting('lake.tenant_id')::uuid,$1,$2,$3,$4,$5,decode($6,'hex'))",
      [sourceId, epoch, resourceId, versionId, name, hash],
    )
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
