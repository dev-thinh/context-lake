import { expect, it } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { database, ids, scope } from '../fixtures/payments.ts'
import { fixture } from './fixture.ts'
import { configure, plan, runEmbeddings } from '../../src/enrichment/index.ts'
import { openRetrieval } from '../../src/retrieval/search.ts'
import { countBodyTokens } from '../../src/chunking/tokenizer.ts'
import { documentItems, selection } from '../../src/documents/manifest.ts'
import { isolated } from '../../src/documents/parse.ts'
import { publish } from '../../src/publish/commit.ts'
import { registerSource } from '../../src/sources/registry.ts'
import { local } from '../fixtures/payments.ts'

const db = database()
it('keeps similar occurrences separate from dependency edges and hides private evidence', async () => {
  const q = db()
  const { write, s, tx } = await fixture(q)
  await write([
    { id: 'one', title: 'service priority' },
    { id: 'two', title: 'unrelated', script: 'service priority' },
  ])
  await configure(q, s, 'fake-v1', ['title', 'script'], 100)
  await plan(q, s)
  await runEmbeddings(tx, s)
  await scope(q, ids.t1, ids.a, 'lake_api')
  const a = await openRetrieval(q, ids.payments, { profile: 'fake-v1' })
  const seed = (await a.search('one')).items[0]
  expect((await a.similar(seed.id))[0]).toMatchObject({ relation: 'similar_to', target: { field: 'script' } })
  await scope(q, ids.t1, ids.b, 'lake_api')
  const b = await openRetrieval(q, ids.payments, { profile: 'fake-v1' })
  expect(await b.similar(seed.id)).toEqual([])
})
it('degrades safely with no corpus, zero budget, offline or incompatible model', async () => {
  const q = db()
  const { s, write, tx } = await fixture(q)
  const read = async (profile: 'fake-v1' | 'fake-v2', offline = false) => {
    await scope(q, ids.t1, ids.b, 'lake_api')
    return (await openRetrieval(q, ids.payments, { profile, offline })).search('priority')
  }
  expect((await read('fake-v1')).items).toEqual([])
  await write([{ id: 'ticket', title: 'incident priority', script: 'priority=1' }])
  await configure(q, s, 'fake-v1', ['title', 'script'], 0)
  expect((await read('fake-v1')).vector).toBe('unavailable')
  await tx((db) => configure(db, s, 'fake-v1', ['title', 'script'], 100))
  await tx((db) => plan(db, s))
  await runEmbeddings(tx, s)
  const online = await read('fake-v1')
  expect(online.vector).toBe('ready')
  expect(online.items.map((i) => i.field)).toEqual(['title'])
  expect(online.items[0].methods).toContain('vector')
  for (const result of [await read('fake-v1', true), await read('fake-v2')]) {
    expect(result.vector).toBe('unavailable')
    expect(result.items[0].methods).toEqual(['fts'])
  }
})

it('compares identical labelled queries with FTS, vector and one-hop declared evidence', async () => {
  const q = db()
  const { tx } = await fixture(q)
  const sourceId = await registerSource(q, { ...local, selection })
  const s = { sourceId, epoch: '1' }
  await q.query('reset role')
  await q.query("update lake.sources set status='active' where source_id=$1", [sourceId])
  await q.query('insert into lake.source_grants values ($1,$2,$3,$4)', [
    ids.t1,
    ids.payments,
    sourceId,
    ids.a,
  ])
  const input = {
    nodes: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }],
    edges: [{ source: 'alpha', target: 'beta' }],
  }
  const sections = await isolated(Buffer.from(JSON.stringify(input)), 'graph.json')
  await tx((db) =>
    publish(db, s, '0', 'fixture', documentItems(sections, [], ids.a), {
      async put() {
        throw Error()
      },
      async get() {
        throw Error()
      },
    }),
  )
  await configure(q, s, 'fake-v1', ['body'], 100)
  await plan(q, s)
  const usage = await runEmbeddings(tx, s)
  const manifest = (
    await q.query('select ordinal,locator,parser,token_count,input_hash from lake.chunks order by locator')
  ).rows
  await scope(q, ids.t1, ids.a, 'lake_api')
  const metrics = []
  for (const mode of ['fts', 'vector', 'graph']) {
    const r = await openRetrieval(q, ids.payments, {
      profile: mode === 'fts' ? undefined : 'fake-v1',
      graph: mode === 'graph',
    })
    const timings: number[] = []
    let found = 0,
      tokens = 0,
      graphEdges = 0,
      correct = 0
    for (const [query, labels] of [
      ['alpha', [0, 1]],
      ['beta', [1]],
      ['gamma', [2]],
    ] as const) {
      const start = performance.now()
      const result = await r.search(query)
      timings.push(performance.now() - start)
      const evidence = await r.inspect(result.items.map((i) => i.id))
      const idsFound = evidence.items.map((i) => JSON.parse(i.text).id)
      expect(idsFound).toContain(query)
      tokens += countBodyTokens(JSON.stringify(evidence))
      found += labels.filter((i) => idsFound.includes(input.nodes[i].id)).length
      for (const [i, item] of result.items.entries())
        if (item.methods.includes('graph')) {
          graphEdges++
          if (query === 'alpha' && idsFound[i] === 'beta') correct++
        }
    }
    if (mode === 'graph') expect([graphEdges, correct]).toEqual([1, 1])
    metrics.push({
      mode,
      queries: 3,
      recallAt10: found / 4,
      p95ms: Math.max(...timings),
      tokens,
      edgePrecision: graphEdges ? correct / graphEdges : null,
      paidCost: 0,
    })
  }
  await mkdir('artifacts/p5', { recursive: true })
  await writeFile(
    'artifacts/p5/quality.json',
    JSON.stringify({ profile: 'fake-v1', usage, manifest, metrics }, null, 2),
  )
}, 30000)
