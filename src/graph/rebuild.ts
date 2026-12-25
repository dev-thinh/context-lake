import type { Sql } from '../db/transaction.ts'
import type { SourceEpoch } from '../resources/identity.ts'
import { contentDigest, type ObjectStore } from '../storage/contract.ts'
import { indexVersions, type IndexEntry } from './publish.ts'
import { indexChunks } from '../chunking/publish.ts'

type Row = {
  tenant_id: string
  resource_id: string
  version_id: string
  kind: string
  external_id: string
  attributes: Record<string, unknown>
  locator: string
  readers: Record<string, string[]>
  objects: Record<string, string> | null
}
// Worker transaction. Pin the same source lock as publish. Savepoint protects the
// previous generation even when a caller catches a missing blob or cancellation.
export async function rebuild(
  db: Sql,
  s: SourceEpoch,
  revision: string,
  store: ObjectStore,
  signal?: AbortSignal,
  only?: 'business_rule' | 'graph',
  force = false,
) {
  const args = [s.sourceId, s.epoch]
  await db.query('savepoint graph_rebuild')
  try {
    // Acquire the publication lock before taking the snapshot used to check the head.
    await db.query('select source_id from lake.sources where source_id=$1 for update', [s.sourceId])
    const head = await db.query(
      `select 1 from lake.sources s join lake.heads h using(tenant_id,source_id)
    where source_id=$1 and epoch=$2 and revision=$3 and status='active'
    and not exists (select from lake.source_epochs e where e.source_id=s.source_id and e.epoch>h.epoch)`,
      [...args, revision],
    )
    if (!head.rows.length) throw Error('stale_revision')
    if (!only)
      await db.query('delete from lake.graph_versions where source_id=$1 and epoch=$2 and active', args)
    let total = 0
    let after: string | null = null
    for (;;) {
      signal?.throwIfAborted()
      const rows: { rows: Row[] } = await db.query<Row>(
        `select r.tenant_id,r.resource_id,r.kind,r.external_id,v.version_id,v.attributes,v.evidence->>'locator' locator,
  (select readers from lake.resource_acl a where (a.tenant_id,a.source_id,a.epoch,a.resource_id)=(r.tenant_id,r.source_id,r.epoch,r.resource_id) order by acl_version desc limit 1) readers,
  (select jsonb_object_agg(field_name,encode(digest,'hex')) from lake.field_objects o where
   (o.tenant_id,o.source_id,o.epoch,o.resource_id,o.version_id)=(r.tenant_id,r.source_id,r.epoch,r.resource_id,v.version_id)) objects
  from lake.resources r join lake.resource_versions v using(tenant_id,source_id,epoch,resource_id)
  where r.source_id=$1 and r.epoch=$2 and r.retired_at is null and v.valid_to is null and v.state='live' and ($3::uuid is null or r.resource_id>$3)
  and ($4::text is null or r.kind=$4) order by r.resource_id limit 128`,
        [...args, after, only === 'graph' ? null : (only ?? null)],
      )
      if (!rows.rows.length) break
      after = rows.rows.at(-1)!.resource_id
      total += rows.rows.length
      const entries: IndexEntry[] = []
      for (const row of rows.rows) {
        signal?.throwIfAborted()
        for (const [field, digest] of Object.entries(row.objects ?? {})) {
          if (!Object.values(row.readers).some((fields) => fields.includes(field))) continue
          const bytes = await store.get({ tenant: row.tenant_id, source: s.sourceId, epoch: s.epoch }, digest)
          if (contentDigest(bytes) !== digest) throw Error('digest_mismatch')
          row.attributes[field] = bytes.toString('utf8')
        }
        if (!only)
          await indexChunks(
            db,
            { ...s, resourceId: row.resource_id, versionId: row.version_id },
            row.kind,
            row.attributes,
            row.locator,
            row.readers,
          )
        entries.push({
          ref: { ...s, resourceId: row.resource_id, versionId: row.version_id },
          input: {
            kind: row.kind,
            externalId: row.external_id,
            fields: row.attributes,
            locator: row.locator,
            readers: row.readers,
          },
        })
      }
      await indexVersions(db, s, entries, force)
    }
    signal?.throwIfAborted()
    await db.query('release savepoint graph_rebuild')
    return total
  } catch (error) {
    await db.query('rollback to savepoint graph_rebuild')
    await db.query('release savepoint graph_rebuild')
    throw error
  }
}
