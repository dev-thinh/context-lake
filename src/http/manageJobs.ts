import { canManage } from '../connections/manage.ts'
import { audit } from '../telemetry/audit.ts'
import { canSync, clean, ensure, one, type Context } from './manageCommon.ts'
import { active } from '../sync/inbox.ts'

export async function latest(ctx: Context, id: string, mode?: string) {
  const { db } = ctx
  const { operation_id } = one(
    (
      await db.query(
        `select operation_id from lake.run_history where source_id=$1
  order by started_at desc,operation_id limit 1`,
        [id],
      )
    ).rows,
  )
  if (mode) await db.query('update lake.run_history set mode=$2 where operation_id=$1', [operation_id, mode])
  return { operation_id }
}
export async function operations(ctx: Context) {
  const { db, actor, group, id, action, q, page } = ctx
  const runs = group === 'sources'
  const source = runs ? id : q.get('source_id')
  if (runs) {
    one(
      (
        await db.query(
          `select from lake.sources s where source_id=$1 and provider<>'file' and ($2 or ${canSync})`,
          [id, actor.admin],
        )
      ).rows,
    )
    return page(
      (
        await db.query(
          `select operation_id run_id,operation_id,mode,state,revision::text published_revision,
  coverage,started_at,finished_at from lake.run_history where source_id=$1 and mode in ('initial','full','delta','reconcile','refresh')
  order by started_at desc,operation_id`,
          [id],
        )
      ).rows.map(clean),
    )
  }
  const rows = (
    await db.query(
      `with jobs as (
  select r.operation_id,r.source_id,r.state,r.mode stage,r.revision::text published_revision,
   case when r.fault in ('auth','expired','forbidden','scope_changed','transient','incomplete','throttled','bad_cursor') then r.fault
   when r.fault is not null then 'source_error' end error_code,r.started_at,
   r.state in ('cancelled','failed') and t.stage in ('cancelled','failed') and t.config_version=c.config_version
    and c.verified_version=c.config_version and c.verified_until>clock_timestamp() and r.epoch=t.epoch
    and not exists(select from lake.run_history newer where newer.source_id=r.source_id and newer.started_at>r.started_at) retryable,
   r.finished_at is null cancellable,case when not s.local_semantic or r.revision is null or e.indexed_revision>r.revision then 'skipped' when e.indexed_revision=r.revision then e.index_state else 'pending' end enrichment
   from lake.run_history r join lake.sources s using(tenant_id,source_id)
   left join lake.enrichment e using(tenant_id,source_id,epoch)
   join lake.streams t using(tenant_id,source_id) join lake.connections c on c.connection_id=t.connection_id
   where ($1 or ${canSync}) and ($2::uuid is null or r.source_id=$2)
  union all
  select p.operation_id,null,case when p.state='complete' then 'succeeded' else p.state end,p.kind,null,
    case when p.state='failed' then 'probe_failed' end,p.created_at,false,p.state='queued',null
    from lake.probes p join lake.connections c using(tenant_id,connection_id)
    where $2 is null and ($1 or ${canManage})
 ) select * from jobs where ($3::uuid is null or operation_id=$3) and ($4::text is null or state=$4)
 order by started_at desc,operation_id`,
      [actor.admin, source, id ?? null, q.get('state')],
    )
  ).rows.map(clean)
  if (!id) return page(rows)
  if (!rows.length && !action) return undefined
  const job = one(rows)
  if (!action) return job
  const src = job.source_id
  if (action === 'retry') {
    ensure(job.retryable, 'conflict')
    const result = await db.query(
      `update lake.streams s set stage='queued',attempt=0,due=0,force_full=true,requested_id=null,fault=null
    from lake.connections c where source_id=$1 and ${active} and stage in ('failed','cancelled') returning source_id`,
      [src],
    )
    ensure(result.rows.length, 'conflict')
    await audit(db, String(src), 'refresh')
    return latest(ctx, String(src))
  }
  ensure(job.cancellable, 'conflict')
  if (src) {
    const result = await db.query(
      `update lake.streams set stage='cancelled',generation=generation+1,lease_until=null where source_id=$1
   and stage in ('queued','running') and exists(select from lake.run_history where operation_id=$2 and finished_at is null)
   returning source_id`,
      [src, id],
    )
    ensure(result.rows.length, 'conflict')
    await db.query('update lake.reservations set settled=true where source_id=$1 and not settled', [src])
  } else {
    const result = await db.query(
      "update lake.probes set state='cancelled' where operation_id=$1 and state='queued' returning operation_id",
      [id],
    )
    ensure(result.rows.length, 'conflict')
  }
  await audit(db, id, 'cancel')
  return { operation_id: id }
}
