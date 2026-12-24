import { canonicalSelection } from '../sources/identity.ts'
import { hash } from '../connections/manage.ts'
import type { Sql } from '../db/transaction.ts'
import type { Selection } from '../sources/identity.ts'
import type { Connection } from '../connections/discover.ts'
import { active } from './inbox.ts'
import { ConnectorError } from '../connectors/validation.ts'

type Budget = { requests: number; bytes: number; ms: number }
type Cap = Budget & { workers: number }
export type Limits = { job: Budget; connection: Cap; tenant: Cap; resumeItsmDev?: boolean }
export const defaults: Limits = {
  job: { requests: 100, bytes: 10485760, ms: 60000 },
  connection: { requests: 1000, bytes: 104857600, ms: 600000, workers: 1 },
  tenant: { requests: 5000, bytes: 524288000, ms: 3000000, workers: 4 },
}
type Stream = {
  interval_ms: number
  source_id: string
  epoch: string
  fingerprint: string
  generation: string
  received: string
  attempt: number
  requested_id: string | null
  force_full: boolean
  selection: Selection[]
}
export type Lease = Stream &
  Connection & {
    completed?: string[]
    start: number
    deadline: number
    limit: Budget
    used: { requests: number; bytes: number }
  }
export async function claim(db: Sql, now: number, limits = defaults): Promise<Lease | undefined> {
  for (const values of Object.values(limits))
    for (const n of Object.values(values))
      if (!Number.isSafeInteger(n) || Number(n) < 1) throw Error('invalid_limit')
  await db.query("select pg_advisory_xact_lock(hashtextextended(current_setting('lake.tenant_id'),27))")
  // Charge the full reservation on lost workers. Never grant free capacity twice.
  await db.query('update lake.reservations set settled=true where not settled and deadline<=$1', [now])
  await db.query(
    `update lake.streams set lease_until=null,force_full=true,requested_id=null,attempt=attempt+1,
 stage=case when attempt>=3 then 'failed' else 'queued' end,fault='expired' where lease_until<=$1`,
    [now],
  )
  const candidates = await db.query<Stream & Connection>(
    `select c.*,s.source_id,s.epoch,s.fingerprint,s.generation,s.received,s.attempt,s.requested_id,s.force_full,s.interval_ms,x.selection
 from lake.streams s join lake.connections c on ${active} join lake.sources x on x.source_id=s.source_id
 where s.received>s.finished and s.stage='queued' and s.due<=$1 and s.lease_until is null
 and not exists(select from lake.streams b where b.connection_id=s.connection_id and b.fault='throttled' and b.due>$1)
 order by s.last_claim,s.source_id for update of s skip locked`,
    [now],
  )
  for (const row of candidates.rows) {
    const core =
      limits === defaults &&
      row.provider === 'servicenow' &&
      row.selection.every((s) => s.filterId === 'itsm-core')
    const completed = core || (limits.resumeItsmDev && row.provider === 'servicenow')
      ? (
          await db.query<{ partition: string }>(
            `select partition from lake.sync_parts p
      where p.source_id=$1 and p.epoch=$2 and p.coverage='complete' and p.fingerprint=$3 and p.success_ms>=(
        select min(extract(epoch from started_at)*1000) from lake.run_history r where r.source_id=p.source_id
        and r.epoch=p.epoch and r.watermark=$4 and r.mode in ('initial','full','reconcile','delta') and r.state in ('failed','running','queued'))`,
            [row.source_id, row.epoch, row.fingerprint, row.received],
          )
        ).rows.map((x) => x.partition)
      : []
    const job = core
      ? completed.length >= row.selection.length - 1
        ? { requests: 100, bytes: 24 * 1024 * 1024, ms: 120000 }
        : { requests: 240, bytes: 48 * 1024 * 1024, ms: 300000 }
      : limits.job
    const scope = {
      connection_id: row.connection_id,
      config_version: String(row.config_version),
      permissionDomain: row.permission_domain,
      containerId: row.external_container_id,
      provider: row.provider,
      probe: row.probe_hash,
      selection: canonicalSelection(row.selection),
      interval_ms: row.interval_ms,
    }
    if (hash(scope) !== row.fingerprint) {
      await db.query("update lake.streams set stage='failed',fault='scope_changed' where source_id=$1", [
        row.source_id,
      ])
      continue
    }
    let fits = true
    for (const [id, cap] of [
      [null, limits.tenant],
      [row.connection_id, limits.connection],
    ] as const) {
      const u = (
        await db.query(
          `select coalesce(sum(requests),0) r,coalesce(sum(bytes),0) b,coalesce(sum(elapsed),0) m,
 count(*) filter(where not settled) w from lake.reservations where (started>$1 or not settled) and ($2::uuid is null or connection_id=$2)`,
          [now - 3600000, id],
        )
      ).rows[0]
      if (
        Number(u.r) + job.requests > cap.requests ||
        Number(u.b) + job.bytes > cap.bytes ||
        Number(u.m) + job.ms > cap.ms ||
        Number(u.w) >= cap.workers
      ) {
        fits = false
        break
      }
    }
    if (!fits) continue
    const deadline = now + job.ms
    const generation = String(BigInt(row.generation) + 1n)
    await db.query(
      `update lake.streams set lease_until=$2,last_claim=$3,generation=$4,stage='running',force_full=false,fault=null where source_id=$1`,
      [row.source_id, deadline, now, generation],
    )
    await db.query(
      `insert into lake.reservations(tenant_id,source_id,generation,connection_id,started,deadline,requests,bytes,elapsed)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        row.tenant_id,
        row.source_id,
        generation,
        row.connection_id,
        now,
        deadline,
        job.requests,
        job.bytes,
        job.ms,
      ],
    )
    return {
      ...row,
      completed,
      config_version: String(row.config_version),
      epoch: String(row.epoch),
      generation,
      deadline,
      start: now,
      limit: { ...job },
      used: { requests: 0, bytes: 0 },
    }
  }
}
// Always take the stream lock inside the transaction that writes the checkpoint.
export async function fence(db: Sql, l: Lease, now: number) {
  const r = await db.query(
    `select 1 from lake.streams s join lake.connections c on ${active}
 where s.source_id=$1 and s.generation=$2 and s.epoch=$3 and s.fingerprint=$4 and s.stage='running'
 and s.lease_until>$5 and c.config_version=$6 and exists(select from lake.sources x where x.source_id=s.source_id and x.selection=$7::jsonb) for update of s,c`,
    [l.source_id, l.generation, l.epoch, l.fingerprint, now, l.config_version, JSON.stringify(l.selection)],
  )
  if (!r.rows.length) throw new ConnectorError('cancelled')
}
export async function finish(db: Sql, l: Lease, now: number, error?: ConnectorError) {
  await fence(db, l, now)
  const retry = error && ['transient', 'throttled', 'incomplete'].includes(error.code) && l.attempt < 3
  const delay = Math.max(error?.retryAfterMs ?? 0, Math.floor(1000 * 2 ** l.attempt * (1 + Math.random())))
  await db.query(
    `update lake.reservations set settled=true,requests=$3,bytes=$4,elapsed=$5 where source_id=$1 and generation=$2 and not settled`,
    [l.source_id, l.generation, l.used.requests, l.used.bytes, Math.max(0, now - l.start)],
  )
  if (error) {
    await db.query(
      `update lake.streams set lease_until=null,stage=$2,fault=$3,due=$4,attempt=attempt+1,force_full=true,requested_id=null where source_id=$1`,
      [l.source_id, retry ? 'queued' : 'failed', error.code, now + delay],
    )
  } else
    await db.query(
      `update lake.streams set lease_until=null,finished=$2,attempt=0,due=0,requested_id=case when received=$2 then null else requested_id end,
 stage=case when received>$2 then 'queued' else 'complete' end where source_id=$1`,
      [l.source_id, l.received],
    )
}
