import type { Transaction } from '../sync/scan.ts'
import { configure, plan } from './plan.ts'
import { runEmbeddings } from './worker.ts'
import { semanticEnabled } from './e5.ts'

type Head = { sourceId: string; epoch: string; revision: string; fields: string[] }
// Single-user worker. Revisit skipped heads after grants are added, and recover interrupted jobs.
export async function indexNext(tx: Transaction) {
  if (!semanticEnabled()) throw Error('model_unavailable')
  const next = await tx(async (db) => {
    const head = (
      await db.query<Head>(`select s.source_id "sourceId",h.epoch::text,h.revision::text,
 array(select distinct jsonb_array_elements_text(p->'fields') from jsonb_array_elements(s.selection) p) fields
 from lake.heads h join lake.sources s using(tenant_id,source_id)
 left join lake.enrichment e using(tenant_id,source_id,epoch)
 where s.status='active' and (s.provider='file' or s.local_semantic)
 and (s.provider='file' or
      (not s.developer_required and coalesce(current_setting('lake.developer',true),'')<>'strict')
      or lake.has_developer_decision(s.source_id,h.epoch))
 and not exists(select from lake.streams t where t.source_id=s.source_id and t.stage in ('queued','running','failed'))
 and not exists(select from lake.source_epochs a where a.source_id=s.source_id and a.epoch>h.epoch)
 and (e.indexed_revision is distinct from h.revision or e.index_state='pending'
 or (e.index_state in ('failed','skipped','quota') and e.checked_at<clock_timestamp()-interval '30 seconds'))
 order by e.checked_at nulls first,s.source_id limit 1 for update of s skip locked`)
    ).rows[0]
    if (!head) return
    const fields = head.fields.filter(
      (f) => !['sys_id', 'sys_updated_on', 'sys_mod_count', 'location', 'links'].includes(f),
    )
    await configure(db, head, 'e5-small-int8-v1', fields, 100_000_000)
    await db.query(
      "update lake.enrichment set checked_at=clock_timestamp(),index_state='pending' where source_id=$1 and epoch=$2",
      [head.sourceId, head.epoch],
    )
    await plan(db, head)
    return head
  })
  if (!next) return false
  const args = [next.sourceId, next.epoch, next.revision]
  try {
    await runEmbeddings(tx, next, true)
    await tx((db) =>
      db.query(
        `update lake.enrichment set indexed_revision=$3,checked_at=clock_timestamp(),index_state=case
 when index_state='quota' then 'quota'
 when not exists(select from lake.embedding_inputs where source_id=$1 and epoch=$2) then 'skipped'
 when exists(select from lake.embedding_inputs i where i.source_id=$1 and i.epoch=$2 and not exists(
 select from lake.vector_bindings b join lake.embedding_jobs j using(tenant_id,source_id,epoch,job_id)
 where b.source_id=$1 and b.epoch=$2 and b.occurrence_id=i.occurrence_id and j.state='done'
 and j.profile=i.profile and j.reuse_domain=i.reuse_domain and j.input_hash=i.input_hash)) then 'failed'
 else 'ready' end where source_id=$1 and epoch=$2`,
        args,
      ),
    )
  } catch (error) {
    await tx((db) =>
      db.query(
        "update lake.enrichment set indexed_revision=$3,checked_at=clock_timestamp(),index_state='failed' where source_id=$1 and epoch=$2",
        args,
      ),
    )
    throw error
  }
  return true
}
