import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Sql } from '../db/transaction.ts'
import { authorized, type Target } from '../auth/authorize.ts'
import { requireAdmin } from '../admin/memberships.ts'
import { audit } from '../telemetry/audit.ts'
import { check } from '../connections/manage.ts'

export const active = `s.connection_id=c.connection_id and s.tenant_id=c.tenant_id and s.config_version=c.config_version and s.probe_hash=c.probe_hash
 and not s.paused and c.verified_version=c.config_version and c.verified_until>clock_timestamp() and exists(select from lake.sources x where x.source_id=s.source_id and x.status='active')`
async function signal(db: Sql, source: string, id: string | null, full: boolean) {
  const result = await db.query(
    `update lake.streams s set received=received+1,
 requested_id=case when $3 then null when received=finished or requested_id=$2 then $2 else null end,
 force_full=force_full or $3,stage=case when lease_until is null then 'queued' else stage end
 from lake.connections c where s.source_id=$1 and ${active} and s.stage not in ('cancelled','failed') returning s.source_id`,
    [source, id, full],
  )
  check(result.rows.length)
}
export async function refresh(db: Sql, target: Target, now: number, id?: string, full = false) {
  check(!id || (typeof id === 'string' && id.length <= 160))
  if (!(await authorized(db, target, 'sync'))) await requireAdmin(db)
  // Cap accepted requests per actor per minute, independently of provider budgets.
  const r = await db.query(
    `insert into lake.refresh_limits values(current_setting('lake.tenant_id')::uuid,current_setting('lake.actor_id')::uuid,$1,1)
 on conflict(tenant_id,actor_id,bucket) do update set calls=lake.refresh_limits.calls+1 where lake.refresh_limits.calls<120 returning calls`,
    [Math.floor(now / 60000)],
  )
  check(r.rows.length)
  await signal(db, target.source, id ?? null, full)
  await audit(db, target.source, 'refresh')
}
export async function webhook(
  db: Sql,
  connection: string,
  raw: Buffer,
  time: number,
  signature: string,
  now: number,
  key: Buffer,
) {
  check(
    key.length >= 32 &&
      raw.length <= 8192 &&
      Number.isSafeInteger(time) &&
      Math.abs(now - time) <= 300000 &&
      /^[a-f0-9]{64}$/.test(signature),
  )
  const mac = createHmac('sha256', key)
    .update(connection + '.' + time + '.')
    .update(raw)
    .digest()
  check(timingSafeEqual(mac, Buffer.from(signature, 'hex')))
  const { source, partition, event } = JSON.parse(raw.toString())
  check(typeof event === 'string' && event.length > 0 && event.length <= 160)
  const r = await db.query(
    `insert into lake.sync_events select s.tenant_id,s.source_id,$3,$4 from lake.streams s join lake.connections c on ${active}
 join lake.sync_parts p on p.source_id=s.source_id and p.epoch=s.epoch and p.partition=$5
 where s.connection_id=$1 and s.source_id=$2 and c.events on conflict do nothing returning event_id`,
    [connection, source, event, now, partition],
  )
  if (!r.rows.length) {
    check(
      (await db.query('select from lake.sync_events where source_id=$1 and event_id=$2', [source, event]))
        .rows.length,
    )
    return false
  }
  await signal(db, source, null, false)
  return true
}
export async function schedule(db: Sql, now: number) {
  return (
    await db.query(
      `update lake.streams s set received=received+1,requested_id=null,force_full=force_full or reconcile_at<=$1,
 next_due=$1+interval_ms::bigint,reconcile_at=case when reconcile_at<=$1 then $1+reconcile_seconds::bigint*1000 else reconcile_at end,
 stage=case when lease_until is null then 'queued' else stage end from lake.connections c
 where ${active} and not s.paused and least(next_due,reconcile_at)<=$1 and s.stage not in ('cancelled','failed') returning source_id`,
      [now],
    )
  ).rows.length
}
export async function cancel(db: Sql, source: string) {
  await requireAdmin(db)
  check(
    (
      await db.query(
        "update lake.streams set stage='cancelled',generation=generation+1,lease_until=null where source_id=$1 and finished<received and stage<>'cancelled' returning source_id",
        [source],
      )
    ).rows.length,
  )
  await db.query('update lake.reservations set settled=true where source_id=$1 and not settled', [source])
  await audit(db, source, 'cancel')
}
