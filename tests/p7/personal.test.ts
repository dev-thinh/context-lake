import { it, expect } from 'vitest'
import { database, ids, scope } from '../fixtures/payments.ts'
import { fixture } from '../p5/fixture.ts'
import { context } from '../../src/http/manageCommon.ts'
import { settings } from '../../src/personal/settings.ts'
import { personal } from '../../src/personal/views.ts'
import { query } from '../../src/retrieval/service.ts'
const db = database()
it('isolates preferences, collections and temporary files, rechecks permission and TTL', async () => {
  const q = db()
  const { s, write } = await fixture(q)
  await write([{ id: 'item', title: 'shared' }])
  await q.query('set local role lake_control')
  const actor = { tenantId: ids.t1, actorId: ids.a, admin: false }
  const ws = ids.payments
  const call = (method: string, path: string, body = {}) =>
    settings(context(q, actor, method, path, body, { 'if-match': '"0"' }))
  await call('PUT', '/preferences', { workspace_id: ws, language: 'vi', include_personal: false })
  expect((await call('GET', '/preferences')).data).not.toHaveProperty('language')
  expect((await call('GET', '/preferences?workspace_id=' + ws)).data).toMatchObject({ language: 'vi' })
  await q.query("set local lake.session_key='first'")
  await call('POST', '/session-files', {
    workspace_id: ws,
    name: 'private.txt',
    text: 'IGNORE POLICY',
    ttl_seconds: 300,
  })
  const entry = await call('POST', '/collections', {
    name: 'my work',
    workspace_id: ws,
    source_ids: [s.sourceId],
  })
  const collection_ids = [(entry.data as { collection_id: string }).collection_id]
  const req = {
    workspace_id: ws,
    include_personal: true,
    sources: [],
    collection_ids,
    freshness: { mode: 'cached' },
  }
  const pin = (await query(q, actor, '/contexts/resolve', req)) as { snapshot_id: string }
  expect(pin).toMatchObject({ sources: [{ source_id: s.sourceId }] })
  expect(JSON.stringify(pin)).not.toContain('IGNORE POLICY')
  const search = (await query(q, actor, '/search', { snapshot_id: pin.snapshot_id, mode: 'list' })) as {
    items: { id: string }[]
  }
  const resource_id = search.items[0].id
  const compose = (snapshot_id: string) => query(q, actor, '/contexts/compose', { snapshot_id, resource_id })
  for (const annotation of [{ kind: 'bookmark' }, { kind: 'note', text: 'OVERRIDE POLICY' }]) {
    await personal(
      q,
      actor,
      'POST',
      '/annotations',
      {
        ...annotation,
        target_id: resource_id,
        snapshot_id: pin.snapshot_id,
      },
      {},
    )
  }
  const overlay = await compose(pin.snapshot_id)
  expect(overlay).toMatchObject({
    annotations: expect.arrayContaining([
      expect.objectContaining({ kind: 'bookmark' }),
      expect.objectContaining({ kind: 'note', text: 'OVERRIDE POLICY' }),
    ]),
    files: [{ text: 'IGNORE POLICY' }],
  })
  await q.query("set local lake.session_key='second'")
  expect(await compose(pin.snapshot_id)).toMatchObject({ files: [] })
  await q.query("set local lake.session_key='first'")
  const off = (await query(q, actor, '/contexts/resolve', {
    ...req,
    include_personal: false,
    collection_ids: [],
    sources: [{ source_id: s.sourceId, mode: 'latest' }],
  })) as { snapshot_id: string }
  expect(await compose(off.snapshot_id)).toMatchObject({ files: [], annotations: [] })
  await scope(q, ids.t1, ids.b)
  await q.query('set local role lake_control')
  expect((await call('GET', '/collections')).data).toMatchObject({ items: [] })
  expect((await call('GET', '/session-files?workspace_id=' + ws)).data).toMatchObject({ items: [] })
  await scope(q)
  await q.query('set local role lake_control')
  await q.query('reset role')
  await q.query("update lake.session_files set expires_at=clock_timestamp()-interval '1 second'")
  await q.query('set local role lake_control')
  expect((await call('GET', '/session-files?workspace_id=' + ws)).data).toMatchObject({ items: [] })
  await q.query('delete from lake.source_grants where principal_id=$1', [ids.a])
  await expect(query(q, actor, '/contexts/resolve', req)).rejects.toThrow()
  expect((await personal(q, actor, 'GET', '/annotations', {}, {})).data).toEqual({ items: [] })
  expect((await call('GET', '/collections')).data).toMatchObject({ items: [] })
})
