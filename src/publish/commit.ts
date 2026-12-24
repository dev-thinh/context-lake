import { batchVersions } from './batch.ts'
import { indexVersions, type IndexEntry } from '../graph/publish.ts'
import { indexChunkBatch } from '../chunking/publish.ts'
import type { Sql } from '../db/transaction.ts'
import type { Change } from '../resources/normalize.ts'
import { appendVersion } from '../resources/versions.ts'
import type { Policy } from '../resources/access.ts'
import type { SourceEpoch } from '../resources/identity.ts'
import type { ObjectStore } from '../storage/contract.ts'
import { check } from '../connections/manage.ts'
import type { Edge } from '../documents/parse.ts'

export type Item = { change: Change; policy?: Policy; edges?: Array<Edge & { field: string }> }
export async function head(db: Sql, s: SourceEpoch) {
  return String(
    (await db.query('select revision from lake.heads where source_id=$1 and epoch=$2', [s.sourceId, s.epoch]))
      .rows[0]?.revision ?? 0,
  )
}
// Caller owns the transaction including checkpoint and job changes. No partial commits.
export async function publish(
  db: Sql,
  s: SourceEpoch,
  base: string,
  op: string,
  items: Item[],
  store: ObjectStore,
) {
  const args = [s.sourceId, s.epoch]
  const source = (
    await db.query(
      `select tenant_id from lake.sources x where source_id=$1 and status='active'
 and $2=(select max(epoch) from lake.source_epochs e where e.source_id=x.source_id) for update`,
      args,
    )
  ).rows[0]
  check(source)
  const tenant = source.tenant_id
  const prior = (
    await db.query('select revision from lake.outbox where source_id=$1 and epoch=$2 and op=$3', [
      ...args,
      op,
    ])
  ).rows[0]
  if (prior) return String(prior.revision)
  check((await head(db, s)) === base)
  const rev = String(BigInt(base) + 1n)
  await db.query('insert into lake.publications values ($1,$2,$3,$4,$5)', [
    tenant,
    ...args,
    rev,
    base === '0' ? null : base,
  ])
  const manifest = []
  for (let offset = 0; offset < items.length; offset += 128) {
    const group = items.slice(offset, offset + 128)
    const indexed: IndexEntry[] = []
    const saved = await batchVersions(db, s, rev, group)
    const tokens = [],
      links = []
    for (const item of group) {
      const { change, policy, edges } = item
      const bulk = saved.get(item)
      const v = bulk ?? (await appendVersion(db, s, rev, change, policy, store))
      manifest.push({
        resource: v.resourceId,
        version: v.versionId,
        op: change.op,
        input: change.hashes.input,
        links: change.hashes.links,
      })
      const ref = { r: v.resourceId, v: v.versionId }
      if (change.op === 'upsert') {
        for (const edge of edges ?? []) {
          check(Object.hasOwn(change.fields, edge.field))
          links.push({ ...ref, ...edge })
        }
      }
      if (bulk?.reused) continue
      indexed.push({
        ref: v,
        input:
          change.op === 'upsert' && policy?.state === 'verified'
            ? { ...change.key, fields: change.fields, locator: change.proof.locator, readers: policy.readers }
            : undefined,
      })
      if (change.op !== 'upsert') continue
      for (const [field, value] of Object.entries(change.fields)) {
        if (typeof value === 'string' && value && !['links', 'location'].includes(field))
          tokens.push({ ...ref, field, value })
      }
    }
    await indexVersions(db, s, indexed)
    await indexChunkBatch(db, s, indexed)
    if (tokens.length)
      await db.query(
        `insert into lake.lexemes
 select $1,$2,$3,r,v,field,to_tsvector('simple',value) from jsonb_to_recordset($4) x(r uuid,v uuid,field text,value text)
 on conflict do nothing`,
        [tenant, ...args, JSON.stringify(tokens)],
      )
    if (links.length)
      await db.query(
        `insert into lake.declarations
 select $1,$2,$3,r,v,field,target,relation,locator from jsonb_to_recordset($4) x(r uuid,v uuid,field text,target text,relation text,locator text)
 on conflict do nothing`,
        [tenant, ...args, JSON.stringify(links)],
      )
  }
  await db.query(
    'insert into lake.outbox(tenant_id,source_id,epoch,revision,op,manifest) values($1,$2,$3,$4,$5,$6)',
    [tenant, ...args, rev, op, JSON.stringify(manifest)],
  )
  await db.query(
    'insert into lake.heads values($1,$2,$3,$4) on conflict(tenant_id,source_id,epoch) do update set revision=excluded.revision',
    [tenant, ...args, rev],
  )
  return rev
}
// At-least-once relay. Consumers deduplicate on the supplied revision key.
export async function relay(db: Sql, send: (id: string, manifest: unknown) => Promise<void>) {
  const row = (
    await db.query(
      `select * from lake.outbox where sent_at is null order by created_at limit 1 for update skip locked`,
    )
  ).rows[0]
  if (!row) return false
  const args = [row.tenant_id, row.source_id, row.epoch, row.revision]
  await send(args.join('/'), row.manifest)
  await db.query(
    'update lake.outbox set sent_at=clock_timestamp() where tenant_id=$1 and source_id=$2 and epoch=$3 and revision=$4',
    args,
  )
  return true
}
