import { it, expect } from 'vitest'
import { database, ids, seed, external, scope } from '../fixtures/payments.js'
import { provider, pins, sdkFor, target, row, end } from '../fixtures/provider.js'
import { ConnectorRegistry } from '../../src/connectors/registry.js'
import { registerSource } from '../../src/sources/registry.js'
import { normalizeBatch, normalizePages } from '../../src/resources/normalize.js'
import { appendVersion } from '../../src/resources/versions.js'
import { readResource } from '../../src/resources/access.js'
import { profile, upsert } from '../fixtures/resource-pages.js'
import { now } from '../fixtures/fake-clock.js'

const db = database()
it('registration alone leaves the database empty, including local File', async () => {
  const q = db()
  const registry = new ConnectorRegistry()
  registry.register(provider(), pins)
  const file = {
    provider: 'file',
    contractVersion: '1',
    async *parse() {
      yield { sectionKey: 'start', locator: 'L1', text: 'example', ordinal: 0 }
    },
  } as const
  const local = registry.registerFile(file, pins)
  expect(local.adapter.provider).toBe('file')
  expect(() => registry.registerFile(file, pins)).toThrow()
  for (const table of ['sources', 'connections', 'resources', 'resource_versions', 'publications']) {
    expect((await q.query('select * from lake.' + table)).rows).toHaveLength(0)
  }
})
it('takes a checked provider page into a protected resource, then denies a revoked grant', async () => {
  const q = db()
  await seed(q)
  const sourceId = await registerSource(q, external)
  const t = target({ sourceId, tenantId: ids.t1, connectionId: ids.cn, accessDomainId: ids.domain })
  const future = '2099-01-01T00:00:00Z'
  const sdk = sdkFor(
    provider({
      async scan() {
        return end([{ ...row(), access: { ...row().access, validUntil: future } }])
      },
    }),
    t,
  )
  const page = await sdk.scan({ mode: 'full', window: await sdk.begin('full') })
  const bound = { ...profile, verifyAccess: () => true }
  const batch = normalizePages([page], t, bound, sdk.verifyPages)
  expect(
    normalizePages([page], { ...t, sourceId: 'wrong' }, bound, sdk.verifyPages).checkpoint,
  ).toBeUndefined()
  expect(normalizePages([{ ...page, rows: [] }], t, bound, sdk.verifyPages).checkpoint).toBeUndefined()
  expect(normalizePages([end([])], t, bound).checkpoint).toBeUndefined()
  expect(batch.coverage).toBe('complete')
  expect(batch.checkpoint?.cursor).toBe('next')
  await q.query('reset role')
  await q.query("update lake.sources set status='active'")
  await q.query('insert into lake.source_grants values ($1,$2,$3,$4)', [
    ids.t1,
    ids.payments,
    sourceId,
    ids.a,
  ])
  await scope(q)
  await q.query('insert into lake.publications values ($1,$2,1,1,null)', [ids.t1, sourceId])
  expect(profile.now).toBe(now)
  const permitted = { state: 'verified', validUntil: future, readers: { [ids.a]: ['title'] } } as const
  await expect(
    appendVersion(q, t, '1', normalizeBatch([upsert()], profile).changes[0], permitted),
  ).rejects.toThrow('scope_changed')
  const unproven = normalizePages([page], t, bound)
  await expect(appendVersion(q, t, '1', unproven.changes[0], permitted)).rejects.toThrow('incomplete')
  await expect(
    appendVersion(q, { ...t, epoch: '2' }, '1', batch.changes[0], {
      state: 'verified',
      validUntil: future,
      readers: { [ids.a]: ['title'] },
    }),
  ).rejects.toThrow('scope_changed')
  const ref = await appendVersion(q, t, '1', batch.changes[0], {
    state: 'verified',
    validUntil: future,
    readers: { [ids.a]: ['title'] },
  })
  await scope(q, ids.t1, ids.a, 'lake_api')
  expect(await readResource(q, ref, ids.payments)).toMatchObject({ fields: { title: 'example' } })
  await q.query('reset role')
  await q.query('delete from lake.source_grants')
  await scope(q, ids.t1, ids.a, 'lake_api')
  expect(await readResource(q, ref, ids.payments, '1')).toBeNull()
})
it('withholds the checkpoint for incomplete, partial or conflicting pages', () => {
  const a = upsert()
  const t = target({ fields: ['title', 'script'] })
  const more = { state: 'more', nextPage: 'p2', rows: [a], scopeDigest: t.scopeDigest } as const
  for (const pages of [
    [more],
    [more, end([upsert('001', 'changed')])],
    [end([{ ...a, fields: {} }])],
    [more, more, end([])],
    [{ ...end([]), scopeDigest: 'wrong' }],
  ]) {
    const result = normalizePages(pages, t, profile)
    expect(result.coverage).toBe('partial')
    expect(result.checkpoint).toBeUndefined()
  }
  const result = normalizePages(
    [
      more,
      {
        state: 'partial',
        rows: [],
        scopeDigest: t.scopeDigest,
        faults: [{ code: 'throttled', correlationId: 'corr', retryAfterMs: 12 }],
      },
    ],
    t,
    profile,
  )
  expect(result.faults).toContainEqual({ code: 'throttled', correlationId: 'corr', retryAfterMs: 12 })
  expect(result.changes).toHaveLength(1)
})
