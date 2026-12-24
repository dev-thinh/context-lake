import type { Sql } from '../db/transaction.ts'
import { digest } from '../resources/normalize.ts'

export const defaults = {
  tokens: 100_000_000,
  upload_bytes: 104857600,
  publish_bytes: 104857600,
  session_bytes: 1048576,
}
type Hold = {
  key: string
  unit: keyof typeof defaults
  amount: number
  actor?: string
  workspace?: string
  input: string
}
const tenant = "current_setting('lake.tenant_id')::uuid"

export async function lockUnit(db: Sql, unit: string) {
  await db.query("select pg_advisory_xact_lock(hashtextextended(current_setting('lake.tenant_id')||$1,70))", [
    unit,
  ])
}

// Caller owns the transaction, including enqueue. A replay never dispatches work.
export async function reserve(db: Sql, h: Hold) {
  if (!Number.isSafeInteger(h.amount) || h.amount <= 0 || !Object.hasOwn(defaults, h.unit))
    throw Error('INVALID_REQUEST')
  const fingerprint = digest(h)
  await db.query("select pg_advisory_xact_lock(hashtextextended(current_setting('lake.tenant_id')||$1,71))", [
    h.key,
  ])
  const old = (await db.query('select fingerprint from lake.usage_holds where logical_key=$1', [h.key]))
    .rows[0]
  if (old) {
    if (old.fingerprint !== fingerprint) throw Error('IDEMPOTENCY_CONFLICT')
    return false
  }
  const args = [h.unit, h.workspace ?? null, h.actor ?? null]
  const start = await allocate(db, h)
  await db.query(`insert into lake.usage_holds values(${tenant},$4,$3,$2,$1,$5,$6,'local-v1',$7)`, [
    ...args,
    h.key,
    h.amount,
    start,
    fingerprint,
  ])
  await db.query(`insert into lake.usage_outbox(tenant_id,logical_key) values(${tenant},$1)`, [h.key])
  return true
}

async function allocate(db: Sql, h: Hold) {
  const start = (await db.query<{ t: string }>('select clock_timestamp()::text t')).rows[0].t
  const meter = await db.query('select lake.meter($1,$2,$3) ok', [h.unit, start, h.amount])
  if (!meter.rows[0].ok) throw Error('QUOTA_EXCEEDED')
  await lockUnit(db, h.unit)
  const args = [h.unit, h.workspace ?? null, h.actor ?? null]
  await db.query(
    `insert into lake.quotas(tenant_id,scope_type,scope_id,unit,period,ceiling)
    select ${tenant},kind,id,$1,'day',$4 from (values ('tenant',${tenant}),('workspace',$2::uuid),('principal',$3::uuid)) s(kind,id)
    where id is not null on conflict do nothing`,
    [...args, defaults[h.unit]],
  )
  const { rows } = await db.query(
    `select available from lake.balances where unit=$1 and (scope_type='tenant'
    or scope_type='workspace' and scope_id=$2 or scope_type='principal' and scope_id=$3)
    order by case scope_type when 'tenant' then 1 when 'workspace' then 2 else 3 end,period`,
    args,
  )
  if (rows.some((r) => Number(r.available) < h.amount)) {
    await db.query('select lake.meter($1,$2,$3)', [h.unit, start, -h.amount])
    throw Error('QUOTA_EXCEEDED')
  }
  return start
}

// The worker transaction locks the job rows. Account for their shared scope
// once, retaining one logical key and reconciliation record per inference.
export async function dispatchTokens(db: Sql, holds: Hold[]) {
  if (
    holds.length < 2 ||
    holds.some(
      (h) =>
        h.actor !== holds[0].actor ||
        h.workspace !== undefined ||
        h.unit !== 'tokens' ||
        !Number.isSafeInteger(h.amount) ||
        h.amount <= 0,
    )
  )
    return false
  const amount = holds.reduce((a, h) => a + h.amount, 0)
  if (!Number.isSafeInteger(amount)) throw Error('INVALID_REQUEST')
  const keys = holds.map((h) => h.key)
  await db.query(
    `select pg_advisory_xact_lock(hashtextextended(current_setting('lake.tenant_id')||k,71))
   from unnest($1::text[]) k order by k`,
    [keys],
  )
  if (
    (await db.query('select 1 from lake.usage_holds where logical_key=any($1::text[]) limit 1', [keys])).rows
      .length
  )
    throw Error('RECONCILIATION_REQUIRED')
  let start
  try {
    start = await allocate(db, { ...holds[0], amount })
  } catch (e) {
    // Fall back to individual reservations to consume a partial remaining quota.
    if (e instanceof Error && e.message === 'QUOTA_EXCEEDED') return false
    throw e
  }
  await db.query(
    `insert into lake.usage_holds select ${tenant},key,$1,null,'tokens',amount,$2,'local-v1',fingerprint
   from jsonb_to_recordset($3) x(key text,amount bigint,fingerprint text)`,
    [
      holds[0].actor ?? null,
      start,
      JSON.stringify(holds.map((h) => ({ key: h.key, amount: h.amount, fingerprint: digest(h) }))),
    ],
  )
  await db.query(
    `insert into lake.usage_outbox(tenant_id,logical_key,state)
   select ${tenant},k,'dispatched' from unnest($1::text[]) k`,
    [keys],
  )
  return true
}

export async function settleTokens(db: Sql, charges: { key: string; actual: number }[]) {
  if (!charges.length) return
  const keys = charges.map((c) => c.key)
  const locked = await db.query<{ logical_key: string; amount: string; state: string }>(
    `select logical_key,h.amount,o.state
   from lake.usage_outbox o join lake.usage_holds h using(tenant_id,logical_key)
   where logical_key=any($1::text[]) and unit='tokens' order by logical_key for update of o`,
    [keys],
  )
  const byKey = new Map(locked.rows.map((r) => [r.logical_key, r]))
  if (
    charges.some(
      (c) => byKey.get(c.key)?.state !== 'dispatched' || Number(byKey.get(c.key)?.amount) !== c.actual,
    )
  ) {
    for (const c of charges) await settle(db, c.key, c.actual)
    return
  }
  await db.query(
    `insert into lake.postings(tenant_id,logical_key,actual,reconciled)
   select tenant_id,logical_key,amount,false from lake.usage_holds where logical_key=any($1::text[])`,
    [keys],
  )
  await db.query(
    "update lake.usage_outbox set state='closed',updated_at=clock_timestamp() where logical_key=any($1::text[])",
    [keys],
  )
}

export async function dispatchCharge(db: Sql, key: string) {
  const { rows } = await db.query(
    "update lake.usage_outbox set state='dispatched',updated_at=clock_timestamp() where logical_key=$1 and state='held' returning transaction_id",
    [key],
  )
  if (!rows.length) throw Error('RECONCILIATION_REQUIRED')
  return rows[0].transaction_id
}
export async function uncertain(db: Sql, key: string) {
  await db.query(
    "update lake.usage_outbox set state='uncertain',updated_at=clock_timestamp() where logical_key=$1 and state in ('held','dispatched')",
    [key],
  )
}
export function reconcile(db: Sql, key: string, actual: number | null) {
  return actual === null ? Promise.resolve(false) : close(db, key, actual, true)
}
export function settle(db: Sql, key: string, actual: number) {
  return close(db, key, actual, false)
}
async function close(db: Sql, key: string, actual: number, reconciled: boolean) {
  // A concurrent settlement can commit while we wait. Read its posting in a new statement.
  await db.query('select state from lake.usage_outbox where logical_key=$1 for update', [key])
  const r = (
    await db.query(
      `select h.amount,h.unit,h.started_at::text,state,p.actual from lake.usage_holds h
    join lake.usage_outbox o using(tenant_id,logical_key) left join lake.postings p using(tenant_id,logical_key)
    where logical_key=$1`,
      [key],
    )
  ).rows[0]
  if (!r) throw Error('NOT_FOUND')
  if (r.state === 'closed') {
    if (Number(r.actual) !== actual) throw Error('IDEMPOTENCY_CONFLICT')
    return false
  }
  if (r.state === 'uncertain' && !reconciled) throw Error('RECONCILIATION_REQUIRED')
  if (!Number.isSafeInteger(actual) || actual < 0 || actual > Number(r.amount))
    throw Error('RECONCILIATION_REQUIRED')
  if (
    actual !== Number(r.amount) &&
    !(await db.query('select lake.meter($1,$2,$3) ok', [r.unit, r.started_at, actual - Number(r.amount)]))
      .rows[0].ok
  )
    throw Error('RECONCILIATION_REQUIRED')
  await db.query(
    `insert into lake.postings(tenant_id,logical_key,actual,reconciled) values(${tenant},$1,$2,$3)`,
    [key, actual, reconciled],
  )
  await db.query(
    "update lake.usage_outbox set state='closed',updated_at=clock_timestamp() where logical_key=$1",
    [key],
  )
  return true
}
