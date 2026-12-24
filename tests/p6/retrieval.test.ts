import { expect, it, vi } from 'vitest'
import { database, ids, scope } from '../fixtures/payments.ts'
import { fixture } from '../p5/fixture.ts'
import { bind, configure, plan } from '../../src/enrichment/plan.ts'
import { embed } from '../../src/enrichment/e5.ts'
import { query } from '../../src/retrieval/service.ts'

vi.mock('../../src/enrichment/e5.ts', () => ({
  semanticEnabled: () => true,
  embed: vi.fn(async (text: string) => {
    const vector = Array<number>(384).fill(0)
    vector[/private|confidential/i.test(text) ? 0 : 1] = 1
    return vector
  }),
}))

const db = database()
it('plans exact and metadata searches without E5 and limits hybrid evidence to granted fields', async () => {
  const q = db()
  const { s, write } = await fixture(q)
  await write([
    { id: 'account', title: 'visible summary', script: 'private action' },
    { id: 'another', title: 'account' },
  ])
  await configure(q, s, 'e5-small-int8-v1', ['title', 'script'], 1000)
  await plan(q, s)
  // Seed deterministic orthogonal vectors without running an ONNX model.
  await q.query(
    `update lake.embedding_jobs j set state='done',charged=billable,
       embedding=case when c.field_name='script' then $1::public.vector else $2::public.vector end
     from (select occurrence_id,field_name from lake.chunks) c
     where j.occurrence_id=c.occurrence_id and j.source_id=$3`,
    [JSON.stringify(await embed('private', 'passage')), JSON.stringify(await embed('visible', 'passage')), s.sourceId],
  )
  await bind(q, s)
  vi.mocked(embed).mockClear()

  async function reader(actorId: string) {
    await scope(q, ids.t1, actorId)
    await q.query('set local role lake_control')
    const actor = { tenantId: ids.t1, actorId, admin: false }
    const { snapshot_id } = await query(q, actor, '/contexts/resolve', {
      workspace_id: ids.payments, sources: [{ source_id: s.sourceId, mode: 'latest' }],
      include_personal: false, freshness: { mode: 'cached' },
    }) as { snapshot_id: string }
    return (text: string, options = {}) => query(q, actor, '/search', {
      snapshot_id, mode: 'ranked', query: text, ...options,
    }) as Promise<{ next_cursor: string; items: { id: string; name: string; excerpt?: string; match: string }[] }>
  }

  const a = await reader(ids.a)
  const exact = (await a('account')).items[0]
  expect(exact.name).toBe('visible summary')
  expect((await a(exact.id)).items[0].id).toBe(exact.id)
  expect((await a('visible', { metadata_only: true })).items[0]).not.toHaveProperty('excerpt')
  expect(embed).not.toHaveBeenCalled()
  const hybrid = await a('confidential')
  expect(hybrid.items).toMatchObject([{ id: exact.id, excerpt: 'private action', match: 'vector' }])
  expect(embed).toHaveBeenCalledTimes(1)
  expect((await a('visible')).items[0]).toMatchObject({ match: 'fts+vector', excerpt: 'visible summary' })
  expect((await a('confidential', { filters: { kinds: ['table'] } })).items).toEqual([])
  expect((await a('confidential', { filters: { tags: ['missing'] } })).items).toEqual([])
  vi.mocked(embed).mockRejectedValueOnce(Error('offline'))
  expect((await a('visible')).items[0]).toMatchObject({ match: 'fts', excerpt: 'visible summary' })
  const first = await a('visible', { limit: 1 })
  expect(first.next_cursor.length).toBeLessThanOrEqual(160)
  const more = { limit: 1, cursor: first.next_cursor }
  expect((await a('visible', more)).items[0].name).toBe('account')
  vi.mocked(embed).mockRejectedValueOnce(Error('offline'))
  await expect(a('visible', more)).rejects.toThrow('SNAPSHOT_INVALIDATED')
  await scope(q)
  await q.query('update lake.enrichment set enrichment_revision=enrichment_revision+1 where source_id=$1', [s.sourceId])
  await q.query('set local role lake_control')
  vi.mocked(embed).mockClear()
  expect((await a('visible')).items).toMatchObject([{ match: 'fts', excerpt: 'visible summary' }])
  await expect(a('visible', more)).rejects.toThrow('SNAPSHOT_INVALIDATED')
  expect(embed).not.toHaveBeenCalled()
  const b = await reader(ids.b)
  expect((await b('confidential')).items).toEqual([])
}, 60000)

it('deduplicates positive vector occurrences before the limit and reports omitted resources', async () => {
  const q = db()
  const { s, write } = await fixture(q)
  await write(Array.from({ length: 51 }, (_, i) => ({
    id: 'r' + i, title: 'repeat', script: 'repeat()',
  })))
  await configure(q, s, 'e5-small-int8-v1', ['title', 'script'], 1000)
  await plan(q, s)
  const vector = JSON.stringify(await embed('repeat', 'passage'))
  await q.query(
    `update lake.embedding_jobs set state='done',charged=billable,embedding=$1::public.vector where source_id=$2`,
    [vector, s.sourceId],
  )
  await bind(q, s)
  await q.query('set local role lake_control')
  const actor = { tenantId: ids.t1, actorId: ids.a, admin: false }
  const { snapshot_id } = await query(q, actor, '/contexts/resolve', {
    workspace_id: ids.payments, sources: [{ source_id: s.sourceId, mode: 'latest' }],
    include_personal: false, freshness: { mode: 'cached' },
  }) as { snapshot_id: string }
  const page = await query(q, actor, '/search', {
    snapshot_id, mode: 'ranked', query: 'synonym', metadata_only: false, limit: 50, max_tokens: 8192,
  }) as { items: { id: string }[]; next_cursor: string | null }
  const idsSeen = page.items.map(i => i.id)
  let last = page
  while (last.next_cursor && idsSeen.length < 50) {
    last = await query(q, actor, '/search', {
      snapshot_id, mode: 'ranked', query: 'synonym', metadata_only: false, limit: 50, max_tokens: 8192,
      cursor: last.next_cursor,
    }) as typeof page
    idsSeen.push(...last.items.map(i => i.id))
  }
  expect(new Set(idsSeen).size).toBe(50)
  expect(last).toMatchObject({ truncated: true, stop_reason: 'visit_limit', next_cursor: null })
}, 60000)

it('prefers the contiguous phrase as evidence over an unordered occurrence', async () => {
  const q = db()
  const { s, write } = await fixture(q)
  await write([{ id: 'one', title: 'summary visible and summary visible', script: 'show visible summary' }])
  await q.query('set local role lake_control')
  const actor = { tenantId: ids.t1, actorId: ids.a, admin: false }
  const { snapshot_id } = await query(q, actor, '/contexts/resolve', {
    workspace_id: ids.payments, sources: [{ source_id: s.sourceId, mode: 'latest' }],
    include_personal: false, freshness: { mode: 'cached' },
  }) as { snapshot_id: string }
  expect(await query(q, actor, '/search', {
    snapshot_id, mode: 'ranked', query: 'visible summary',
  })).toMatchObject({ items: [{ excerpt: 'show visible summary' }] })
})
