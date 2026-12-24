import { randomUUID } from 'node:crypto'
import type { Sql } from '../db/transaction.ts'
import { counter, type SourceEpoch } from '../resources/identity.ts'
import { digest } from '../resources/normalize.ts'
import { instant } from '../resources/validate.ts'
import { authorizedCode, extractor } from '../graph/structure.ts'
import type { Item } from './commit.ts'

const tenant = "current_setting('lake.tenant_id')::uuid"

// Only new inline rows and exact replays use this path. ACL transitions,
// replacement, recreation and tombstones go through appendVersion.
export async function batchVersions(db: Sql, s: SourceEpoch, rev: string, items: Item[]) {
  const saved = new Map<Item, SourceEpoch & { resourceId: string; versionId: string; reused: boolean }>()
  if (items.length < 2) return saved
  const scope = [s.sourceId, counter(s.epoch)]
  const binding = items[0].change.binding
  const keys = new Set<string>()
  const input = []
  for (const [idx, { change, policy }] of items.entries()) {
    if (
      change.op !== 'upsert' ||
      policy?.state !== 'verified' ||
      !change.evidence ||
      JSON.stringify(change.binding) !== JSON.stringify(binding)
    )
      continue
    const { kind, externalId } = change.key
    const key = JSON.stringify([kind, externalId])
    if (keys.has(key)) return saved
    keys.add(key)
    const until = policy.validUntil
    if (!(instant(until) <= instant(change.access.validUntil))) throw Error('unverified_access')
    if (
      !Object.values(policy.readers).every(
        (fields) => Array.isArray(fields) && fields.every((f) => typeof f === 'string' && f),
      )
    )
      throw Error('invalid_policy')
    const readers = Object.fromEntries(
      Object.entries(policy.readers).map(([id, fields]) => [
        id,
        [...new Set(fields.filter((f) => Object.hasOwn(change.fields, f)))].sort(),
      ]),
    )
    input.push({
      idx,
      kind,
      external_id: externalId,
      part: change.evidence.partition,
      names: Object.keys(change.fields),
      until,
      readers,
      allowed: authorizedCode(kind, change.fields, readers),
      ...change.hashes,
    })
  }
  if (!input.length) return saved
  if (binding) {
    const b = binding
    if (
      !b.complete ||
      b.sourceId !== s.sourceId ||
      b.epoch !== s.epoch ||
      !(
        await db.query(
          `select 1 from lake.source_connections sc join lake.connections c using(tenant_id,connection_id,permission_domain)
       where tenant_id=$1 and source_id=$2 and connection_id=$3 and permission_domain=$4
       and c.config_version=$5 and c.verified_version=c.config_version and c.verified_until>clock_timestamp()`,
          [b.tenantId, b.sourceId, b.connectionId, b.accessDomainId, b.configVersion],
        )
      ).rows.length
    )
      throw Error('scope_changed')
  }
  await db.query("select pg_advisory_xact_lock(hashtextextended(current_setting('lake.tenant_id')||$1,0))", [
    JSON.stringify([s.sourceId.toLowerCase(), s.epoch]),
  ])
  const args = [...scope, JSON.stringify(input)]
  // Lock identities before reading latest grants in a separate statement.
  await db.query(
    `select r.resource_id from lake.resources r join jsonb_to_recordset($3) i(kind text,external_id text)
    using(kind,external_id) where source_id=$1 and epoch=$2 and retired_at is null for update of r`,
    args,
  )
  const { rows } = await db.query<{
    idx: number
    resource_id: string | null
    version_id: string
    reusable: boolean
  }>(
    `select i.idx,r.resource_id,v.version_id,
      (r.retired_at is null and v.valid_from<$5 and v.state='live'
       and v.record_hash=decode(i.record,'hex') and v.metadata_hash=decode(i.metadata,'hex')
       and v.input_hash=decode(i.input,'hex') and v.link_hash=decode(i.links,'hex')
       and a.state='verified' and a.readers=i.readers and a.verified_until=i.until
       and a.acl_version=coalesce((select acl_version from lake.revision_acl p where p.source_id=$1 and p.epoch=$2
        and p.resource_id=r.resource_id and p.revision>=v.valid_from order by revision desc limit 1),v.acl_version)
       and g.active and g.extractor=$6 and g.code_fields=i.allowed) reusable
    from jsonb_to_recordset($3) i(idx int,kind text,external_id text,part text,names text[],until timestamptz,
      readers jsonb,allowed text[],record text,metadata text,input text,links text)
    left join lateral (select * from lake.resources where source_id=$1 and epoch=$2 and kind=i.kind
      and external_id=i.external_id order by retired_at desc nulls first limit 1) r on true
    left join lake.resource_versions v on v.source_id=$1 and v.epoch=$2 and v.resource_id=r.resource_id and v.valid_to is null
    left join lateral (select * from lake.resource_acl where source_id=$1 and epoch=$2 and resource_id=r.resource_id
      order by acl_version desc limit 1) a on true
    left join lake.graph_versions g on g.source_id=$1 and g.epoch=$2 and g.resource_id=r.resource_id and g.version_id=v.version_id
    where exists(select from lake.sources s,jsonb_array_elements(s.selection) partition_scope(partition_data)
      where s.source_id=$1 and s.status='active' and partition_data->>'partition'=i.part
      and (partition_data->'fields') ?& i.names and (s.provider='file')=$4)`,
    [...args, !binding, rev, extractor],
  )
  if (rows.length !== input.length) throw Error('scope_changed')
  const old = new Map(rows.map((row) => [row.idx, row]))
  const fresh = [],
    seen = [],
    aliases = []
  for (const row of input) {
    const item = items[row.idx],
      change = item.change,
      current = old.get(row.idx)!
    if (current.resource_id) {
      if (current.reusable) {
        seen.push(current.resource_id)
        saved.set(item, {
          ...s,
          resourceId: current.resource_id,
          versionId: current.version_id,
          reused: true,
        })
      }
      continue
    }
    if (change.op !== 'upsert' || change.objectFields.length) continue
    const r = randomUUID(),
      v = randomUUID()
    fresh.push({
      ...row,
      r,
      v,
      attributes: change.fields,
      evidence: change.evidence,
      policy: digest(['verified', row.until, row.readers]),
    })
    for (const [field, value] of Object.entries(change.aliases))
      aliases.push({ r, v, field, value, key: value.normalize('NFC') })
    saved.set(item, { ...s, resourceId: r, versionId: v, reused: false })
  }
  if (seen.length) {
    const updated = await db.query(
      `update lake.resources set last_seen_revision=$3 where source_id=$1 and epoch=$2
      and resource_id=any($4::uuid[]) and coalesce(last_seen_revision,0)<$3 returning resource_id`,
      [...scope, rev, seen],
    )
    if (updated.rows.length !== seen.length) throw Error('stale_revision')
  }
  if (!fresh.length) return saved
  const ids = [...scope, rev, JSON.stringify(fresh)]
  await db.query(
    `insert into lake.resources(tenant_id,source_id,epoch,resource_id,kind,external_id,last_seen_revision)
    select ${tenant},$1,$2,r,kind,external_id,$3 from jsonb_to_recordset($4) x(r uuid,kind text,external_id text)`,
    ids,
  )
  await db.query(
    `insert into lake.resource_acl select ${tenant},$1,$2,r,1,'verified',until,readers,decode(policy,'hex')
    from jsonb_to_recordset($3) x(r uuid,until timestamptz,readers jsonb,policy text)`,
    [...scope, ids[3]],
  )
  await db.query(`update lake.tenants set authz_version=authz_version+$1 where tenant_id=${tenant}`, [
    fresh.length,
  ])
  await db.query(
    `insert into lake.resource_versions(tenant_id,source_id,epoch,resource_id,version_id,valid_from,
    state,native_version,observed_at,evidence,record_hash,metadata_hash,link_hash,input_hash,acl_hash,acl_version,attributes)
    select ${tenant},$1,$2,r,v,$3,'live',evidence->>'nativeVersion',(evidence->>'observedAt')::timestamptz,evidence,
    decode(record,'hex'),decode(metadata,'hex'),decode(links,'hex'),decode(input,'hex'),decode(acl,'hex'),1,attributes
    from jsonb_to_recordset($4) x(r uuid,v uuid,evidence jsonb,record text,metadata text,links text,input text,acl text,attributes jsonb)`,
    ids,
  )
  if (aliases.length)
    await db.query(
      `insert into lake.aliases select ${tenant},$1,$2,r,v,field,key,value,'1'
    from jsonb_to_recordset($3) x(r uuid,v uuid,field text,key text,value text)`,
      [...scope, JSON.stringify(aliases)],
    )
  return saved
}
