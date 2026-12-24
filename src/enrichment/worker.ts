import { createHash } from 'node:crypto'
import {
  dispatchTokens,
  settleTokens,
  reserve,
  dispatchCharge,
  settle as post,
  uncertain,
} from '../usage/ledger.ts'
import type { Sql } from '../db/transaction.ts'
import type { SourceEpoch } from '../resources/identity.ts'
import type { Transaction } from '../sync/scan.ts'
import { bind, lock, reconcile } from './plan.ts'
import { e5Ids } from '../chunking/tokenizer.ts'
import { embedBatch } from './e5.ts'
import { fakeVector, dimensions, type Profile } from './profile.ts'

type Input = {
  domain: string
  job_id: string
  body: string
  input_hash: string
  profile: Profile
  billable: number
  owner_id: string | null
}

async function dispatch(db: Sql, s: SourceEpoch, bulk: boolean) {
  // Bulk runs reconcile at plan/drain time. Still serialize each lease with
  // source publication and configuration before rechecking embedding_inputs.
  if (bulk) await lock(db, s)
  else await reconcile(db, s)
  await db.query("select pg_advisory_xact_lock(hashtextextended(current_setting('lake.tenant_id'),51))")
  const { rows } = await db.query<Input>(
    `with waiting as materialized (
       select * from lake.embedding_jobs where source_id=$1 and epoch=$2 and state='ready'
       and not exists(select from lake.embedding_jobs where state='leased' and lease_until>clock_timestamp())
       order by job_id limit ${bulk ? 64 : 16}
     ), inputs as materialized (
       select * from lake.embedding_inputs where source_id=$1 and epoch=$2
       and occurrence_id=any(array(select occurrence_id from waiting))
     ), batch as (
       select j.job_id,i.body,sum(j.billable) over(order by j.job_id) tokens
       from waiting j join inputs i
         using(tenant_id,source_id,epoch,occurrence_id,profile,reuse_domain,input_hash,billable)
     ) update lake.embedding_jobs j set state='leased',lease_until=clock_timestamp()+interval '30 seconds'
       from batch b where j.source_id=$1 and j.epoch=$2 and j.job_id=b.job_id and j.state='ready' and b.tokens<=4096
       returning encode(j.reuse_domain,'hex') domain,j.job_id,j.profile,j.input_hash,j.billable,j.owner_id,b.body`,
    [s.sourceId, s.epoch],
  )
  const holds = rows.map((row) => ({
    key: 'embedding:' + row.job_id,
    amount: row.billable,
    actor: row.owner_id ?? undefined,
    unit: 'tokens' as const,
    input: row.profile + ':' + row.input_hash,
  }))
  if (await dispatchTokens(db, holds)) return rows
  const accepted: Input[] = []
  for (const row of rows) {
    const key = 'embedding:' + row.job_id
    try {
      if (!(await reserve(db, holds[accepted.length]))) throw Error('RECONCILIATION_REQUIRED')
      await dispatchCharge(db, key)
      accepted.push(row)
    } catch (e) {
      if (!(e instanceof Error && e.message === 'QUOTA_EXCEEDED')) throw e
      await db.query(
        "update lake.embedding_jobs set state='ready',lease_until=null where job_id=any($1::uuid[])",
        [rows.slice(accepted.length).map((r) => r.job_id)],
      )
      await db.query(
        "update lake.enrichment set index_state='quota',checked_at=clock_timestamp() where source_id=$1 and epoch=$2",
        [s.sourceId, s.epoch],
      )
      break
    }
  }
  return accepted
}

type Result = { job_id: string; charged: number; vector: string | null }
async function settle(db: Sql, s: SourceEpoch, results: Result[], bulk: boolean) {
  await lock(db, s)
  const { rows } = await db.query(
    `with pending as materialized (
       select j.*,r.charged actual,r.vector from lake.embedding_jobs j
       join jsonb_to_recordset($3) r(job_id uuid,charged integer,vector text) using(job_id)
       where j.source_id=$1 and j.epoch=$2 and j.state='leased'
     ), inputs as materialized (
       select * from lake.embedding_inputs where source_id=$1 and epoch=$2
       and occurrence_id=any(array(select occurrence_id from pending))
     ), outcomes as (
       select j.job_id,j.actual,j.vector,case
         when j.vector is null or j.lease_until<=clock_timestamp() then 'dead'
         when i.occurrence_id is null then 'cancelled' else 'done' end outcome
       from pending j left join inputs i using(tenant_id,source_id,epoch,occurrence_id,profile,reuse_domain,input_hash,billable)
     ) update lake.embedding_jobs j set charged=o.actual,lease_until=null,state=o.outcome,
         embedding=case when o.outcome='done' then o.vector::public.vector end
       from outcomes o where j.source_id=$1 and j.epoch=$2 and j.job_id=o.job_id and j.state='leased'
       returning j.state`,
    [s.sourceId, s.epoch, JSON.stringify(results)],
  )
  await settleTokens(
    db,
    results.map((r) => ({ key: 'embedding:' + r.job_id, actual: r.charged })),
  )
  const attached = rows.filter((r) => r.state === 'done').length
  if (attached && !bulk) await bind(db, s)
  return attached
}

// No database transaction spans model inference.
export async function runEmbeddings(tx: Transaction, s: SourceEpoch, bulk = false) {
  const stats = { calls: 0, tokens: 0, attached: 0 }
  for (;;) {
    const batch = await tx((db) => dispatch(db, s, bulk))
    if (!batch.length) {
      if (bulk) {
        const cancelled = await tx(async (db) => {
          const cleared = await reconcile(db, s)
          await bind(db, s)
          return cleared
        })
        // A completely stale first page can hide authorized jobs further down.
        // Retry only on actual progress, so quota exhaustion still stops the run.
        if (cancelled) continue
      }
      return stats
    }
    batch.sort((a, b) => a.domain.localeCompare(b.domain) || a.billable - b.billable)
    const results: Result[] = []
    let pending: Input[] = []
    try {
      while (results.length < batch.length) {
        const start = results.length,
          first = batch[start]
        pending = []
        const ids: number[][] = []
        for (const row of batch.slice(start, start + 8)) {
          if (
            row.domain !== first.domain ||
            row.profile !== first.profile ||
            row.billable > 2 * first.billable
          )
            break
          const tokens = row.profile === 'e5-small-int8-v1' ? e5Ids(row.body, 'passage') : null
          const charged = tokens?.length ?? row.body.trim().split(/\s+/u).length
          if (
            charged !== row.billable ||
            createHash('sha256').update(row.body).digest('hex') !== row.input_hash
          ) {
            if (!pending.length) results.push({ job_id: row.job_id, charged: 0, vector: null })
            break
          }
          pending.push(row)
          if (tokens) ids.push(tokens)
        }
        if (!pending.length) continue
        const vectors = ids.length
          ? await embedBatch(ids)
          : pending.map((row) => fakeVector(row.body, row.profile))
        for (const [i, { job_id, billable, profile }] of pending.entries()) {
          const values = vectors[i]
          stats.calls++
          stats.tokens += billable
          const valid =
            values.length === dimensions[profile] &&
            values.every(Number.isFinite) &&
            Math.hypot(...values) > 0
          results.push({ job_id, charged: billable, vector: valid ? JSON.stringify(values) : null })
        }
      }
    } catch (error) {
      await tx(async (db) => {
        await settle(db, s, results, bulk)
        for (const failed of pending) await uncertain(db, 'embedding:' + failed.job_id)
        for (const item of batch.slice(results.length + pending.length))
          await post(db, 'embedding:' + item.job_id, 0)
        await db.query(
          `update lake.embedding_jobs set state='dead',lease_until=null,
          charged=case when job_id=any($2::uuid[]) then billable else 0 end where job_id=any($1::uuid[]) and state='leased'`,
          [batch.slice(results.length).map((i) => i.job_id), pending.map((i) => i.job_id)],
        )
      })
      throw error
    }
    stats.attached += await tx((db) => settle(db, s, results, bulk))
  }
}
