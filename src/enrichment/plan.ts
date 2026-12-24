import type { Sql } from '../db/transaction.ts'
import type { SourceEpoch } from '../resources/identity.ts'
import { dimensions, type Profile } from './profile.ts'

// Serialize with publication and approval changes. All routines taking Sql
// run inside the caller's tenant-scoped worker transaction.
export async function lock(db: Sql, s: SourceEpoch) {
  await db.query('select 1 from lake.sources where source_id=$1 for update', [s.sourceId])
}

export async function configure(
  db: Sql,
  s: SourceEpoch,
  profile: Profile | null,
  fields: string[],
  tokenLimit: number,
) {
  if (
    (profile !== null && !Object.hasOwn(dimensions, profile)) ||
    !Number.isSafeInteger(tokenLimit) ||
    tokenLimit < 0 ||
    fields.some((f) => !f.trim())
  )
    throw Error('invalid_enrichment_config')
  await lock(db, s)
  const changed = await db.query(
    `insert into lake.enrichment as e (tenant_id,source_id,epoch,profile,fields,token_limit)
     values(current_setting('lake.tenant_id')::uuid,$1,$2,$3,$4,$5)
     on conflict(tenant_id,source_id,epoch) do update
     set profile=excluded.profile,fields=excluded.fields,token_limit=excluded.token_limit,
         enrichment_revision=e.enrichment_revision+1
     where (e.profile,e.fields,e.token_limit) is distinct from (excluded.profile,excluded.fields,excluded.token_limit)
     returning 1`,
    [s.sourceId, s.epoch, profile, [...new Set(fields)].sort(), tokenLimit],
  )
  if (changed.rows.length)
    await db.query(
      `update lake.embedding_jobs set state='cancelled',lease_until=null,
         charged=case when state='ready' then 0 else billable end
       where source_id=$1 and epoch=$2 and state in ('ready','leased')`,
      [s.sourceId, s.epoch],
    )
}

export async function reconcile(db: Sql, s: SourceEpoch) {
  await lock(db, s)
  await db.query(
    `update lake.usage_outbox o set state='uncertain',updated_at=clock_timestamp()
    from lake.embedding_jobs j where j.source_id=$1 and j.epoch=$2 and j.state='leased'
      and j.lease_until<=clock_timestamp() and o.logical_key='embedding:'||j.job_id and o.state='dispatched'`,
    [s.sourceId, s.epoch],
  )
  const removed = await db.query<{ cancelled: boolean }>(
    `with cleared as (
     update lake.embedding_jobs j set state=case when state='leased' then 'dead' else 'cancelled' end,
        charged=case when state='leased' then billable else 0 end, lease_until=null
     where source_id=$1 and epoch=$2 and (lease_until<=clock_timestamp() or
       (state='ready' and not exists(select from lake.embedding_inputs i
         where (i.source_id,i.epoch,i.occurrence_id,i.profile,i.reuse_domain,i.input_hash,i.billable)=
               (j.source_id,j.epoch,j.occurrence_id,j.profile,j.reuse_domain,j.input_hash,j.billable))))
     returning state)
     select exists(select from cleared where state='cancelled') cancelled`,
    [s.sourceId, s.epoch],
  )
  return removed.rows[0].cancelled
}

// New occurrences can bind to an existing vector even when the planner has
// no model work. Keep the binding and its independent revision atomic.
export async function bind(db: Sql, s: SourceEpoch) {
  await db.query(
    `with added as (
      insert into lake.vector_bindings
      select i.tenant_id,i.source_id,i.epoch,i.occurrence_id,j.job_id
      from lake.embedding_inputs i join lake.embedding_jobs j
        using(tenant_id,source_id,epoch,profile,reuse_domain,input_hash)
      where i.source_id=$1 and i.epoch=$2 and j.state='done'
      on conflict do nothing returning 1
     ) update lake.enrichment set enrichment_revision=enrichment_revision+1
       where source_id=$1 and epoch=$2 and exists(select from added)`,
    [s.sourceId, s.epoch],
  )
}

export async function plan(db: Sql, s: SourceEpoch) {
  await reconcile(db, s)
  await bind(db, s)
  const { rows } = await db.query<{ jobs: number; tokens: string }>(
    `with missing as (
      select distinct on (i.reuse_domain,i.input_hash)
        i.tenant_id,i.source_id,i.epoch,i.occurrence_id,i.owner_id,i.profile,i.reuse_domain,i.input_hash,i.billable
      from lake.embedding_inputs i
      where i.source_id=$1 and i.epoch=$2 and not exists(
        select from lake.embedding_jobs j where (j.state in ('ready','leased','done') or exists(
          select from lake.usage_outbox o where o.logical_key='embedding:'||j.job_id and o.state in ('dispatched','uncertain')))
          and (j.source_id,j.epoch,j.profile,j.reuse_domain,j.input_hash)=
              (i.source_id,i.epoch,i.profile,i.reuse_domain,i.input_hash))
      order by i.reuse_domain,i.input_hash,i.occurrence_id
     ), budget as (
      select token_limit-coalesce((select sum(coalesce(charged,billable)) from lake.embedding_jobs
        where source_id=$1 and epoch=$2),0) available from lake.enrichment where source_id=$1 and epoch=$2
     ), held as (
      insert into lake.embedding_jobs(tenant_id,source_id,epoch,occurrence_id,owner_id,profile,reuse_domain,input_hash,billable)
      select tenant_id,source_id,epoch,occurrence_id,owner_id,profile,reuse_domain,input_hash,billable
      from (select *,sum(billable) over(order by billable,occurrence_id) required from missing) m
      where required<=(select available from budget)
      on conflict do nothing returning billable
     ) select count(*)::int jobs,coalesce(sum(billable),0)::text tokens from held`,
    [s.sourceId, s.epoch],
  )
  return { jobs: rows[0].jobs, tokens: Number(rows[0].tokens) }
}
