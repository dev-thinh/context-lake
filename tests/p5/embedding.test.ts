import { expect, it } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { configure, plan, runEmbeddings } from '../../src/enrichment/index.ts'
import type { Transaction } from '../../src/sync/scan.ts'
import { database, ids } from '../fixtures/payments.ts'
import { fixture } from './fixture.ts'
import { retireObjects } from '../../src/storage/collect.ts'

const db = database()

it('keeps identical bytes in different field policies separate and honors retention before purging', async () => {
  const q = db()
  const { s, write, tx } = await fixture(q)
  await q.query('reset role')
  await q.query(
    "insert into lake.documents(tenant_id,document_id,source_id,owner_id,title) values($1,$2,$3,$4,'Private')",
    [ids.t1, ids.payments, s.sourceId, ids.a],
  )
  await write([
    { id: 'first', title: 'same', script: 'same' },
    { id: 'second', title: 'same' },
  ])
  await configure(q, s, 'fake-v1', ['title', 'script'], 2)
  expect(await plan(q, s)).toEqual({ jobs: 2, tokens: 2 })
  await runEmbeddings(tx, s)
  await q.query('set local role lake_reader')
  expect((await q.query('select * from lake.current_vectors')).rows).toHaveLength(3)
  await q.query('reset role')
  await q.query("update lake.documents set deleted=true,purge_after=now()-interval '1 day'")
  await q.query("update lake.sources set status='retired'")
  await tx(retireObjects)
  expect((await q.query('select * from lake.current_vectors')).rows).toEqual([])
  expect(
    (await q.query('select job_id from lake.embedding_jobs where embedding is not null')).rows,
  ).toHaveLength(2)
  await q.query('reset role')
  await q.query('update lake.documents set held=false')
  await tx(retireObjects)
  expect((await q.query('select * from lake.vector_bindings')).rows).toEqual([])
  expect((await q.query('select charged,embedding from lake.embedding_jobs')).rows).toEqual(
    Array(2).fill({ charged: 1, embedding: null }),
  )
})

it('G5.2 charges 30,000 then 900 tokens across 50 readers, independently of publication', async () => {
  const q = db()
  const { s, tx, write } = await fixture(q, 50)
  const rows = (n: number, edit: string) =>
    Array.from({ length: n }, (_, i) => ({ id: String(i), title: 'the '.repeat(299) + edit + i }))
  await write(rows(100, 'initial'))
  await configure(q, s, 'fake-v1', ['title'], 30900)
  expect(await plan(q, s)).toEqual({ jobs: 100, tokens: 30000 })
  const initial = await runEmbeddings(tx, s)
  expect(initial).toEqual({ calls: 100, tokens: 30000, attached: 100 })
  await write(rows(3, 'new'))
  expect((await q.query('select occurrence_id from lake.current_vectors')).rows).toHaveLength(97)
  expect(await plan(q, s)).toEqual({ jobs: 3, tokens: 900 })
  const delta = await runEmbeddings(tx, s)
  expect(delta).toEqual({ calls: 3, tokens: 900, attached: 3 })
  await mkdir('artifacts/p5', { recursive: true })
  await writeFile(
    'artifacts/p5/usage.json',
    JSON.stringify({ profile: 'fake-v1', readers: 50, initial, delta }, null, 2),
  )
  expect((await q.query('select occurrence_id from lake.current_vectors')).rows).toHaveLength(100)
  expect(
    (
      await q.query(
        'select revision::int, enrichment_revision>0 enriched from lake.heads join lake.enrichment using(tenant_id,source_id,epoch)',
      )
    ).rows,
  ).toEqual([{ revision: 2, enriched: true }])
  expect((await q.query('select sum(charged)::int used from lake.embedding_jobs')).rows).toEqual([
    { used: 30900 },
  ])
}, 60000)

it('isolates identical private inputs by source and owner', async () => {
  const q = db()
  const { create, tx } = await fixture(q)
  for (const owner of [ids.a, ids.b]) {
    const { s, write } = await create([owner])
    await q.query('reset role')
    await q.query(
      'insert into lake.documents(tenant_id,document_id,owner_id,source_id,title) values($1,$2,$3,$4,$5)',
      [ids.t1, owner === ids.a ? ids.payments : ids.support, owner, s.sourceId, 'Private'],
    )
    await write([{ id: 'one', title: 'same input' }])
    await configure(q, s, 'fake-v1', ['title'], 2)
    expect(await plan(q, s)).toEqual({ jobs: 1, tokens: 2 })
    expect((await runEmbeddings(tx, s)).calls).toBe(1)
  }
  expect((await q.query('select owner_id, charged from lake.embedding_jobs order by owner_id')).rows).toEqual(
    [ids.a, ids.b].map((owner_id) => ({ owner_id, charged: 2 })),
  )
})

it.each(['delete', 'expire', 'switch'])(
  'settles a dispatched call once, discarding the stale result on %s',
  async (action) => {
    const q = db()
    const { s, write, tx } = await fixture(q)
    await write([{ id: 'one', title: 'late result' }])
    await configure(q, s, 'fake-v1', ['title'], 2)
    await plan(q, s)
    let boundary = 0
    const interrupted: Transaction = async (fn) => {
      // Simulate an intervening commit between dispatch and settlement.
      if (++boundary === 2) {
        if (action === 'delete') await write([{ id: 'one' }])
        if (action === 'switch') await configure(q, s, 'fake-v2', ['title'], 2)
        if (action === 'expire')
          await q.query("update lake.embedding_jobs set lease_until=now()-interval '1 minute'")
      }
      return tx(fn)
    }
    expect(await runEmbeddings(interrupted, s)).toEqual({ calls: 1, tokens: 2, attached: 0 })
    expect((await q.query('select * from lake.current_vectors')).rows).toEqual([])
    expect((await q.query('select charged from lake.embedding_jobs')).rows).toEqual([{ charged: 2 }])
    expect((await plan(q, s)).jobs).toBe(0)
    expect((await runEmbeddings(tx, s)).calls).toBe(0)
  },
)
