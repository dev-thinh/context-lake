import type { Sql } from '../db/transaction.ts'
import type { ResourceRef, SourceEpoch } from '../resources/identity.ts'
import { authorizedCode, extractor, structure, type Input } from './structure.ts'

export type IndexEntry = { ref: ResourceRef & { versionId: string }; input?: Input }
export async function indexVersions(db: Sql, s: SourceEpoch, batch: IndexEntry[], force = false) {
  if (!batch.length) return
  const args = [s.sourceId, s.epoch]
  const versions = batch.map(({ ref, input }) => ({
    r: ref.resourceId,
    v: ref.versionId,
    allowed: input ? authorizedCode(input.kind, input.fields, input.readers) : null,
    locator: input ? String(input.fields.location || input.locator) : null,
  }))
  const params = [...args, JSON.stringify(versions)]
  await db.query(
    `update lake.graph_versions g set active=false from jsonb_to_recordset($3) x(r uuid,v uuid)
    where source_id=$1 and epoch=$2 and resource_id=x.r and active and version_id<>x.v`,
    params,
  )
  await db.query(
    `delete from lake.graph_versions using jsonb_to_recordset($3) x(r uuid,v uuid,allowed text[])
    where source_id=$1 and epoch=$2 and resource_id=x.r and version_id=x.v and x.allowed is not null
    and ($5::boolean or code_fields is distinct from x.allowed or extractor<>$4)`,
    [...params, extractor, force],
  )
  const added = await db.query(
    `insert into lake.graph_versions
    (tenant_id,source_id,epoch,resource_id,version_id,extractor,script_allowed,active,locator,code_fields)
    select current_setting('lake.tenant_id')::uuid,$1,$2,r,v,$4,cardinality(allowed)>0,true,locator,allowed
    from jsonb_to_recordset($3) x(r uuid,v uuid,allowed text[],locator text) where allowed is not null
    on conflict do nothing returning version_id`,
    [...params, extractor],
  )
  const ids = new Set(added.rows.map((row) => row.version_id))
  const effects = [],
    terms = [],
    refs = []
  for (const { ref, input } of batch) {
    if (!input || !ids.has(ref.versionId)) continue
    const data = await structure(input)
    for (const e of data.effects) effects.push({ ...e, r: ref.resourceId, v: ref.versionId })
    for (const term of data.terms) terms.push({ ...term, r: ref.resourceId, v: ref.versionId })
    for (const item of data.refs) refs.push({ ...item, r: ref.resourceId, v: ref.versionId })
  }
  if (effects.length)
    await db.query(
      `insert into lake.graph_effects select current_setting('lake.tenant_id')::uuid,$1,$2,r,v,relation,name,receiver,locator,required
      from jsonb_to_recordset($3) x(r uuid,v uuid,relation text,name text,receiver text,locator text,required text[])
      on conflict do nothing`,
      [...args, JSON.stringify(effects)],
    )
  if (terms.length)
    await db.query(
      `insert into lake.graph_terms select current_setting('lake.tenant_id')::uuid,$1,$2,r,v,term,required
    from jsonb_to_recordset($3) x(r uuid,v uuid,term text,required text[]) on conflict do nothing`,
      [...args, JSON.stringify(terms)],
    )
  if (refs.length)
    await db.query(
      `insert into lake.graph_refs select current_setting('lake.tenant_id')::uuid,$1,$2,r,v,proof,required,namespace,term,relation,method,locator,reverse
    from jsonb_to_recordset($3) x(r uuid,v uuid,proof text, required text[],namespace text,term text,relation text,method text,locator text,reverse boolean) on conflict do nothing`,
      [...args, JSON.stringify(refs)],
    )
}
