import { it, expect } from 'vitest'
import { database, ids, scope } from '../fixtures/payments.ts'
import { fixture } from '../p5/fixture.ts'
import { query } from '../../src/retrieval/service.ts'

const db = database()
const actor = { tenantId: ids.t1, actorId: ids.a, admin: false }
it('binds the cursor to the actor, parameters and immutable publication, then revokes the snapshot', async () => {
  const q = db()
  const { s, write, create } = await fixture(q)
  await write([
    { id: 'a', title: 'first' },
    { id: 'b', title: 'second' },
  ])
  const other = await create([ids.a])
  await other.write([{ id: 'z', title: 'PRIVATE' }])
  const input = {
    workspace_id: ids.payments,
    sources: [{ mode: 'latest', source_id: s.sourceId }],
    include_personal: false,
    freshness: { mode: 'cached' },
  }
  const call = async (path: string, body: Record<string, unknown>, actorId = ids.a) => {
    await scope(q, ids.t1, actorId)
    await q.query('set local role lake_control')
    return query(q, { ...actor, actorId }, path, body) as Promise<{
      snapshot_id: string
      next_cursor: string
      items: { id: string; excerpt: string }[]
    }>
  }
  const resolve = '/contexts/resolve'
  const { snapshot_id } = await call(resolve, input)
  const params = { mode: 'list', snapshot_id, limit: 1 }
  const first = await call('/search', params)
  expect(first.next_cursor).toBeTruthy()
  const next = { ...params, cursor: first.next_cursor }
  await expect(call('/search', { ...next, cursor: next.cursor + 'x' })).rejects.toThrow('INVALID_REQUEST')
  await expect(call('/search', { ...next, filters: { kinds: ['ticket'] } })).rejects.toThrow(
    'INVALID_REQUEST',
  )
  await expect(call('/search', next, ids.b)).rejects.toThrow('SNAPSHOT_EXPIRED')
  await write([
    { id: 'a', title: 'new A' },
    { id: 'b', title: 'new B' },
  ])
  const last = await call('/search', next)
  expect([...first.items, ...last.items].map((i) => i.excerpt).sort()).toEqual(['first', 'second'])
  expect(last.next_cursor).toBeNull()
  const latest = await call(resolve, input)
  const fresh = await call('/search', { mode: 'list', snapshot_id: latest.snapshot_id })
  expect(fresh.items.map((i) => i.excerpt).sort()).toEqual(['new A', 'new B'])
  const pins = (published_revision: string) => ({
    ...input,
    sources: [{ mode: 'pin', source_id: s.sourceId, epoch: '1', published_revision }],
  })
  const pinned = await call(resolve, pins('1'))
  expect((await call('/search', { ...params, snapshot_id: pinned.snapshot_id })).items).toEqual(first.items)
  await expect(call(resolve, pins('999999999999999999999'))).rejects.toThrow('SNAPSHOT_EXPIRED')
  await q.query('delete from lake.source_grants where source_id=$1 and principal_id=$2', [s.sourceId, ids.a])
  await expect(call('/search', next)).rejects.toThrow('SNAPSHOT_INVALIDATED')
  await expect(call(resolve, input)).rejects.toThrow('FORBIDDEN')
})
