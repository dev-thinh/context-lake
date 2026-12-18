import type { Sql } from '../db/transaction.ts'
import type { ResourceRef } from '../resources/identity.ts'
import { authorizedCode, extractor, structure, type Input } from './structure.ts'

export async function indexVersion(db: Sql, v: ResourceRef & { versionId: string }, input?: Input) {
  const args = [v.sourceId, v.epoch, v.resourceId, v.versionId]
  await db.query(
    'update lake.graph_versions set active=false where source_id=$1 and epoch=$2 and resource_id=$3 and active and version_id<>$4',
    args,
  )
  if (!input) return
  const permitted = authorizedCode(input.kind, input.fields, input.readers)
  await db.query(
    'delete from lake.graph_versions where source_id=$1 and epoch=$2 and resource_id=$3 and version_id=$4 and (code_fields is distinct from $5::text[] or extractor<>$6)',
    [...args, permitted, extractor],
  )
  const added = await db.query(
    `insert into lake.graph_versions
 (tenant_id,source_id,epoch,resource_id,version_id,extractor,script_allowed,active,locator,code_fields)
 values(current_setting('lake.tenant_id')::uuid,$1,$2,$3,$4,$5,cardinality($7::text[])>0,true,$6,$7)
 on conflict do nothing returning version_id`,
    [...args, extractor, String(input.fields.location || input.locator), permitted],
  )
  if (!added.rows.length) return
  const { terms, refs } = await structure(input)
  if (terms.length)
    await db.query(
      `insert into lake.graph_terms select current_setting('lake.tenant_id')::uuid,$1,$2,$3,$4,term,required
 from jsonb_to_recordset($5) x(term text,required text[]) on conflict do nothing`,
      [...args, JSON.stringify(terms)],
    )
  if (refs.length)
    await db.query(
      `insert into lake.graph_refs select current_setting('lake.tenant_id')::uuid,$1,$2,$3,$4,proof,required,namespace,term,relation,method,locator,reverse
 from jsonb_to_recordset($5) x(proof text, required text[],namespace text,term text,relation text,method text,locator text,reverse boolean) on conflict do nothing`,
      [...args, JSON.stringify(refs)],
    )
}
