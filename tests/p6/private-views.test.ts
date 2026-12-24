import { expect, it } from 'vitest'
import { database, ids, scope } from '../fixtures/payments.ts'
import { fixture } from '../p5/fixture.ts'
import { personal } from '../../src/personal/views.ts'
import { query } from '../../src/retrieval/service.ts'
import { once } from '../../src/http/idempotency.ts'
const db = database()
it('hides annotations and layout on owner change, stale edit and lost access', async () => {
  const q = db()
  const { s, write } = await fixture(q)
  await write([{ id: 'one', title: 'shared' }])
  const activate = async (actorId: string) => {
    await scope(q, ids.t1, actorId)
    await q.query('set local role lake_control')
    return { actorId, tenantId: ids.t1, admin: false }
  }
  const a = await activate(ids.a)
  const { snapshot_id } = (await query(q, a, '/contexts/resolve', {
    workspace_id: ids.payments,
    include_personal: false,
    sources: [{ source_id: s.sourceId, mode: 'latest' }],
    freshness: { mode: 'cached' },
  })) as { snapshot_id: string }
  const { items } = (await query(q, a, '/search', { snapshot_id, mode: 'list' })) as {
    items: { id: string }[]
  }
  const target_id = items[0].id
  for (const [route, body] of [
    ['/annotations', { kind: 'note', target_id, text: 'PRIVATE_A_731', snapshot_id }],
    ['/views', { name: 'Private layout', snapshot_id, resource_ids: [target_id] }],
  ] as const) {
    const saved = await personal(q, a, 'POST', route, body, {})
    const path =
      route + '/' + (saved.data as Record<string, string>)[route === '/views' ? 'view_id' : 'annotation_id']
    await expect(personal(q, a, 'PATCH', path, body, { 'if-match': '"0"' })).rejects.toThrow(
      'VERSION_CONFLICT',
    )
    const b = await activate(ids.b)
    expect((await personal(q, b, 'GET', route, {}, {})).data).toEqual({ items: [] })
    await expect(personal(q, b, 'GET', path, {}, {})).rejects.toThrow('NOT_FOUND')
    await activate(ids.a)
    expect((await personal(q, a, 'GET', path, {}, {})).etag).toBe('1')
  }
  await q.query('delete from lake.source_grants where principal_id=$1', [ids.a])
  expect((await personal(q, a, 'GET', '/annotations', {}, {})).data).toEqual({ items: [] })
  expect((await personal(q, a, 'GET', '/views', {}, {})).data).toEqual({ items: [] })
})
it('replays a committed operation once and refuses mismatched requests', async () => {
  const q = db()
  await fixture(q)
  await q.query('set local role lake_control')
  let calls = 0
  const run = (body: object) =>
    once(q, 'POST /workspaces', 'key', body, async () => ({ data: { id: ++calls } }))
  expect(await run({ name: 'a' })).toEqual(await run({ name: 'a' }))
  expect(calls).toBe(1)
  await expect(run({ name: 'b' })).rejects.toThrow('IDEMPOTENCY_CONFLICT')
})
