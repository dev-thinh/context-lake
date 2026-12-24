import { it, expect } from 'vitest'
import { database, ids, scope } from '../fixtures/payments.ts'
import { fixture } from '../p5/fixture.ts'
import { configure, plan, runEmbeddings } from '../../src/enrichment/index.ts'
import { query } from '../../src/retrieval/service.ts'
import { fairQueue } from '../../src/jobs/fairness.ts'
const db = database()
it('protects control and publishing work and rotates tenants', () => {
  const queue = fairQueue()
  for (let i = 0; i < 20; i++) queue.add('personal', ids.t1, async () => 'a')
  queue.add('personal', ids.t2, async () => 'b')
  queue.add('publish', ids.t2, async () => 'publish')
  queue.add('control', ids.t2, async () => 'revoke')
  return expect(Promise.all(Array.from({ length: 4 }, () => queue.next()))).resolves.toEqual([
    'revoke',
    'publish',
    'a',
    'b',
  ])
})
it('keeps FTS available when the tenant model budget runs out', async () => {
  const q = db()
  const { s, tx, write } = await fixture(q)
  await write([{ id: 'one', title: 'critical payment' }])
  await q.query('reset role')
  await q.query(
    "insert into lake.quotas(tenant_id,scope_type,scope_id,period,unit,ceiling) values($1,'tenant',$1,'day','tokens',1)",
    [ids.t1],
  )
  await scope(q)
  await configure(q, s, 'fake-v1', ['title'], 100)
  await plan(q, s)
  expect((await runEmbeddings(tx, s)).calls).toBe(0)
  await q.query('set local role lake_control')
  const actor = { tenantId: ids.t1, actorId: ids.a, admin: false }
  const { snapshot_id } = (await query(q, actor, '/contexts/resolve', {
    workspace_id: ids.payments,
    include_personal: false,
    sources: [{ source_id: s.sourceId, mode: 'latest' }],
    freshness: { mode: 'cached' },
  })) as { snapshot_id: string }
  expect(await query(q, actor, '/search', { snapshot_id, query: 'critical', mode: 'ranked' })).toMatchObject({
    items: [{ excerpt: 'critical payment' }],
  })
})
