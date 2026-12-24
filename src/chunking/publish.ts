import type { IndexEntry } from '../graph/publish.ts'
import type { SourceEpoch } from '../resources/identity.ts'
import type { Sql } from '../db/transaction.ts'
import type { ResourceRef } from '../resources/identity.ts'
import { chunks, countTokens } from './manifest.ts'

export function technicalTerms(text: string) {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._]/g, ' ')
}

export async function indexChunks(
  db: Sql,
  ref: ResourceRef & { versionId: string },
  kind: string,
  fields: Record<string, unknown>,
  locator: string,
  readers: Readonly<Record<string, readonly string[]>>,
) {
  return indexChunkBatch(db, ref, [{ ref, input: { kind, fields, locator, readers, externalId: '' } }])
}
export async function indexChunkBatch(db: Sql, s: SourceEpoch, batch: IndexEntry[]) {
  const rows = batch.flatMap(({ ref, input: source }) => {
    if (!source) return []
    const { kind, fields, locator, readers } = source
    const allowed = new Set(Object.values(readers).flat())
    const input = Object.fromEntries(Object.entries(fields).filter(([name]) => allowed.has(name)))
    return chunks(kind, input, locator).map((c) => ({
      ...c,
      r: ref.resourceId,
      v: ref.versionId,
      billable: countTokens(c.text),
      terms: technicalTerms(c.text),
    }))
  })
  if (!rows.length) return
  await db.query(
    `insert into lake.chunks(tenant_id,source_id,epoch,resource_id,version_id,
      field_name,ordinal,body,input_hash,token_count,billable,parser,locator,parent,start_offset,end_offset,tokens)
     select current_setting('lake.tenant_id')::uuid,$1,$2,r,v,
       field,ordinal,text,hash,tokens,billable,parser,locator,parent,"start","end",
       to_tsvector('simple',text || ' ' || terms)
     from jsonb_to_recordset($3) x(r uuid,v uuid,field text,ordinal int,text text,hash text,tokens int,billable int,
       parser text,locator text,parent text,"start" int,"end" int,terms text)
     on conflict do nothing`,
    [s.sourceId, s.epoch, JSON.stringify(rows)],
  )
}
