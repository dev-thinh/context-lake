import { it, expect } from 'vitest'
import { database, ids, scope } from '../fixtures/payments.ts'
import { fixture } from './fixture.ts'
import { configure, plan, runEmbeddings } from '../../src/enrichment/index.ts'
import type { Sql } from '../../src/db/transaction.ts'

const db = database()
const rows = Array.from({ length: 32 }, (_, i) => ({ id: 'row' + i, title: 'name' + i }))
it('publishes and accounts in bounded batches and replays unchanged inputs without rebuilding', async () => {
  const q = db()
  const statements: string[] = []
  const traced: Sql = {
    query(sql, params) {
      statements.push(sql)
      return q.query(sql, params)
    },
  }
  const { write, s, tx } = await fixture(traced)
  statements.length = 0
  await write(rows)
  expect(statements.length).toBeLessThan(35)
  await configure(q, s, 'fake-v1', ['title'], 100)
  expect(await plan(q, s)).toEqual({ jobs: 32, tokens: 32 })
  statements.length = 0
  expect(await runEmbeddings(tx, s, true)).toEqual({ calls: 32, attached: 32, tokens: 32 })
  expect(statements.length).toBeLessThan(45)
  const sourceLock = statements.findIndex((sql) =>
    sql.includes('from lake.sources where source_id=$1 for update'),
  )
  const dispatchLock = statements.findIndex((sql) => sql.includes('pg_advisory_xact_lock'))
  expect(sourceLock).toBeGreaterThanOrEqual(0)
  expect(dispatchLock).toBeGreaterThan(sourceLock)
  expect(
    (
      await q.query(
        "select count(*)::int n from lake.postings join lake.usage_outbox using(tenant_id,logical_key) where state='closed' and actual=1",
      )
    ).rows,
  ).toEqual([{ n: 32 }])
  statements.length = 0
  await write(rows)
  expect(statements.some((s) => s.includes('insert into lake.chunks'))).toBe(false)
  expect(
    (await q.query('select count(*)::int n from lake.resources where last_seen_revision=2')).rows,
  ).toEqual([{ n: 32 }])
  expect(await plan(q, s)).toEqual({ jobs: 0, tokens: 0 })
  await q.query('reset role')
  await q.query("update lake.resource_acl set verified_until=now()-interval '1 hour'")
  await scope(q)
  await write(rows)
  expect((await q.query('select count(*)::int n from lake.revision_acl where revision=3')).rows).toEqual([
    { n: 32 },
  ])
})
it('reserves only the funded prefix when the batch exceeds quota', async () => {
  const q = db()
  const { write, s, tx } = await fixture(q)
  await write(rows.slice(0, 4))
  await q.query('reset role')
  await q.query(
    "insert into lake.quotas(tenant_id,scope_type,scope_id,period,unit,ceiling) values($1,'tenant',$1,'day','tokens',2)",
    [ids.t1],
  )
  await scope(q)
  await configure(q, s, 'fake-v1', ['title'], 100)
  await plan(q, s)
  expect(await runEmbeddings(tx, s, true)).toEqual({ calls: 2, attached: 2, tokens: 2 })
  expect((await q.query('select count(*)::int n from lake.usage_holds')).rows).toEqual([{ n: 2 }])
})
it('does not lease stale bulk work when field grants expire between plan and dispatch', async () => {
  const q = db()
  const { write, s, tx } = await fixture(q)
  await write(rows.slice(0, 4))
  await configure(q, s, 'fake-v1', ['title'], 100)
  expect((await plan(q, s)).jobs).toBe(4)
  await q.query('reset role')
  await q.query("update lake.resource_acl set verified_until=now()-interval '1 hour'")
  await scope(q)
  expect(await runEmbeddings(tx, s, true)).toEqual({ calls: 0, attached: 0, tokens: 0 })
  expect((await q.query('select state from lake.embedding_jobs')).rows).toEqual(
    Array(4).fill({ state: 'cancelled' }),
  )
  expect((await q.query('select logical_key from lake.usage_holds')).rows).toEqual([])
})
it('drains valid jobs beyond a full stale page without charging revoked work', async () => {
  const q = db()
  const { write, s, tx } = await fixture(q)
  await write(Array.from({ length: 66 }, (_, i) => ({ id: 'id' + i, title: 'item' + i })))
  await configure(q, s, 'fake-v1', ['title'], 100)
  expect((await plan(q, s)).jobs).toBe(66)
  await q.query('reset role')
  await q.query(`update lake.resource_acl set verified_until=now()-interval '1 hour'
    where resource_id in (select c.resource_id from lake.embedding_jobs j join lake.chunks c
      using(tenant_id,source_id,epoch,occurrence_id) order by j.job_id limit 64)`)
  await scope(q)
  expect(await runEmbeddings(tx, s, true)).toEqual({ calls: 2, attached: 2, tokens: 2 })
  expect((await q.query('select count(*)::int n from lake.usage_holds')).rows).toEqual([{ n: 2 }])
})
