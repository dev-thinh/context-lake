import { expect, it } from 'vitest'
import { configure, plan, runEmbeddings } from '../../src/enrichment/index.ts'
import { database, ids } from '../fixtures/payments.ts'
import { fixture } from './fixture.ts'

const db = database()
const empty = { jobs: 0, tokens: 0 }

it('requires a published input, an enabled profile, field approval and a funded hold', async () => {
  const q = db()
  const { s, tx, write } = await fixture(q)
  expect(await plan(q, s)).toEqual(empty)
  await write([{ id: 'one', title: 'short title', script: 'private()' }])
  expect(await plan(q, s)).toEqual(empty)
  await configure(q, s, 'fake-v1', [], 100)
  expect(await plan(q, s)).toEqual(empty)
  await configure(q, s, 'fake-v1', ['title'], 0)
  expect(await plan(q, s)).toEqual(empty)
  expect((await runEmbeddings(tx, s)).calls).toBe(0)
  await configure(q, s, 'fake-v1', ['title'], 2)
  expect(await plan(q, s)).toEqual({ jobs: 1, tokens: 2 })
  expect(await plan(q, s)).toEqual(empty)
  await write([{ id: 'two', title: 'second' }])
  expect(await plan(q, s)).toEqual(empty)
  expect(await runEmbeddings(tx, s)).toEqual({ calls: 1, tokens: 2, attached: 1 })
  expect(await plan(q, s)).toEqual(empty)
  expect((await q.query('select charged from lake.embedding_jobs')).rows).toEqual([{ charged: 2 }])
})

it('reuses repeated content and moved occurrences, keeping profiles separate', async () => {
  const q = db()
  const { s, tx, write } = await fixture(q)
  await write([
    { id: 'one', title: 'same' },
    { id: 'two', title: 'same' },
  ])
  await configure(q, s, 'fake-v1', ['title'], 10)
  expect(await plan(q, s)).toEqual({ jobs: 1, tokens: 1 })
  expect((await runEmbeddings(tx, s)).calls).toBe(1)
  await write([
    { id: 'one', title: 'same', script: 'metadata()' },
    { id: 'moved', title: 'same' },
  ])
  expect(await plan(q, s)).toEqual(empty)
  const current = () => q.query('select profile,vector_dims(embedding) dims from lake.current_vectors')
  expect((await current()).rows).toEqual(Array(3).fill({ profile: 'fake-v1', dims: 64 }))
  await configure(q, s, 'fake-v2', ['title'], 10)
  expect((await current()).rows).toEqual([])
  expect(await plan(q, s)).toEqual({ jobs: 1, tokens: 1 })
  await runEmbeddings(tx, s)
  expect((await current()).rows).toEqual(Array(3).fill({ profile: 'fake-v2', dims: 96 }))
  await configure(q, s, null, [], 0)
  expect((await current()).rows).toEqual([])
})

it.each(['grant', 'acl', 'source', 'budget', 'profile'])(
  'releases queued holds on %s revocation',
  async (reason) => {
    const q = db()
    const { s, tx, write } = await fixture(q)
    await write([{ id: 'one', title: 'approved', script: 'private()' }])
    await configure(q, s, 'fake-v1', ['script'], 10)
    expect((await plan(q, s)).jobs).toBe(1)
    await q.query('reset role')
    if (reason === 'grant') await q.query('delete from lake.source_grants where principal_id=$1', [ids.a])
    if (reason === 'acl') await q.query("update lake.resource_acl set verified_until=now()-interval '1 hour'")
    if (reason === 'source') await q.query("update lake.sources set status='blocked'")
    if (reason === 'budget') await tx((db) => configure(db, s, 'fake-v1', ['script'], 0))
    if (reason === 'profile') await tx((db) => configure(db, s, null, [], 10))
    expect((await runEmbeddings(tx, s)).calls).toBe(0)
    expect((await q.query('select state, charged from lake.embedding_jobs')).rows).toEqual([
      { state: 'cancelled', charged: 0 },
    ])
    expect(await plan(q, s)).toEqual(empty)
  },
)
