import { it, expect } from 'vitest'
import { database, ids, scope } from '../fixtures/payments.ts'
import { fixture } from './fixture.ts'
import { openRetrieval } from '../../src/retrieval/search.ts'
import { countBodyTokens } from '../../src/chunking/tokenizer.ts'
const db = database()

it('publishes immutable per-field occurrences atomically with the P4 head', async () => {
  const q = db()
  const { write } = await fixture(q)
  const rows = [{ id: 'a1', title: 'incident.priority', script: 'current.secret = true;' }]
  await write(rows)
  await write(rows)
  const result = await q.query('select field_name,body from lake.chunks order by field_name')
  expect(result.rows).toEqual([
    { field_name: 'script', body: rows[0].script },
    { field_name: 'title', body: rows[0].title },
  ])
  await scope(q, ids.t1, ids.a, 'lake_api')
  expect((await q.query("select has_table_privilege('lake.chunks','SELECT') allowed")).rows).toEqual([
    { allowed: false },
  ])
})

it('filters before ranking, separates duplicate aliases and invalidates stale citations', async () => {
  const q = db()
  const { s, write, create } = await fixture(q)
  await write(
    Array.from({ length: 55 }, (_, i) => ({
      id: 'id' + i,
      title: 'incident.priority',
      script: 'privateOnly()',
    })),
  )
  const second = await create()
  await second.write([{ id: 'id0', title: 'incident.priority' }])
  const read = async () => {
    await scope(q, ids.t1, ids.b, 'lake_api')
    return openRetrieval(q, ids.payments)
  }
  const r = await read()
  const exact = await r.search('id0')
  expect(exact.items.map((i) => i.source).sort()).toEqual([s.sourceId, second.s.sourceId].sort())
  expect(exact.items.every((i) => i.methods.includes('id'))).toBe(true)
  expect((await r.search('privateOnly')).items).toEqual([])
  const a = await r.search('priority')
  expect(a.items).toHaveLength(10)
  const personal = await create([ids.a])
  await personal.write([{ id: 'note', title: 'priority priority priority PRIVATE_A_731' }])
  const later = await read()
  expect(await later.search('priority')).toEqual(a)
  expect((await later.search('incident.priority')).items[0].methods).toContain('alias')
  const first = await later.list({ kind: 'ticket', limit: 20 })
  expect(first.complete).toBe(false)
  const secondPage = await later.list({ kind: 'ticket', limit: 20, cursor: first.cursor })
  const third = await later.list({ kind: 'ticket', limit: 20, cursor: secondPage.cursor })
  expect(third.complete).toBe(true)
  expect(new Set([...first.items, ...secondPage.items, ...third.items].map((i) => i.id)).size).toBe(56)
  await expect(later.list({ kind: 'section', cursor: first.cursor })).rejects.toThrow('invalid_cursor')
  const hit = a.items[0]
  const inspected = await later.inspect([hit.id], 1024)
  expect(inspected.items[0]).toMatchObject({
    id: hit.id,
    version: hit.version,
    locator: hit.locator,
    text: 'incident.priority',
  })
  await write([{ id: 'id0', title: 'replacement' }])
  await scope(q, ids.t1, ids.b, 'lake_api')
  await expect(later.inspect([hit.id], 1024)).rejects.toThrow('snapshot_changed')
})

it('binds the snapshot to the actor and budgets serialized citations', async () => {
  const q = db()
  const { write } = await fixture(q)
  await write([{ id: 'ticket', title: 'word '.repeat(300), script: 'hiddenValue()' }])
  await scope(q, ids.t1, ids.a, 'lake_api')
  const r = await openRetrieval(q, ids.payments)
  const hit = (await r.search('hiddenValue')).items[0]
  expect(hit.field).toBe('script')
  const long = (await r.search('word')).items[0]
  expect((await r.inspect([long.id], 32)).items).toEqual([])
  const result = await r.inspect([long.id], 380)
  expect(countBodyTokens(JSON.stringify(result))).toBeLessThanOrEqual(380)
  expect(result.limited).toBe(true)
  expect(result.items[0].text.length).toBeGreaterThan(0)
  expect(result.items[0].text.length).toBeLessThan(1500)
  await scope(q, ids.t1, ids.b, 'lake_api')
  await expect(r.inspect([hit.id], 1024)).rejects.toThrow('snapshot_changed')
  const b = await openRetrieval(q, ids.payments)
  expect((await b.inspect([hit.id], 1024)).items).toEqual([])
})
