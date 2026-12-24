import { expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import { database, ids, seed, scope } from '../fixtures/payments.ts'
import { fakeClock } from '../fixtures/fake-clock.ts'
import { all, pins } from '../fixtures/provider.ts'
import { profile, upsert } from '../fixtures/resource-pages.ts'
import { ConnectorRegistry } from '../../src/connectors/registry.ts'
import {
  approve,
  bind,
  preview,
  requestProbe,
  changeConnection,
  type Proposal,
} from '../../src/connections/manage.ts'
import { probeNext } from '../../src/connections/discover.ts'
import { runNext, type Transaction, type Worker } from '../../src/sync/scan.ts'
import { claim, defaults, finish } from '../../src/sync/lease.ts'
import { refresh, webhook, cancel } from '../../src/sync/inbox.ts'
import type { Mode, PullConnector } from '../../src/sources/contract.ts'
const databaseFixture = database()
async function fixture() {
  const db = databaseFixture()
  await seed(db)
  await db.query('reset role')
  await db.query('update lake.principals set administrator=true where principal_id=$1', [ids.a])
  const control = async () => {
    await db.query('set local role lake_control')
  }
  const worker = () => scope(db)
  const tx: Transaction = async (fn) => {
    await worker()
    return fn(db)
  }
  const clock = fakeClock()
  const origins = new Map([
    ['https://a.example.org', 'A'],
    ['https://b.example.org', 'B'],
  ])
  const input = {
    name: 'A',
    provider: 'servicenow',
    base_url: 'https://a.example.org',
    access_domain_id: ids.domain,
    auth_type: 'oauth_client_credentials',
    secret_ref: 'vault://' + ids.t1 + '/one',
  }
  const state = {
    fail: '',
    modes: [] as Mode[],
    reads: 0,
    delta: true,
    omit: false,
    version: '1',
    ids: ['001', '002'],
    hook: async () => {},
    deny: false,
  }
  const env: Worker = {
    clock,
    origins,
    catalog: ['incident', 'other'].map((partition) => ({
      partition,
      fields: ['title'],
      kind: 'ticket',
      filters: ['mine'],
    })),
    async open({ origin, ref, redirect }) {
      if (ref.endsWith('bad') || redirect !== 'error') throw Error('private')
      const adapter: PullConnector = {
        provider: 'servicenow',
        contractVersion: '1',
        capabilities: { ...all, delta: state.delta },
        async probe() {
          return { containerId: origins.get(origin)!, scopeDigest: 'verified' }
        },
        async *discover() {
          for (const partition of ['incident', 'other'])
            yield { partition, fields: ['title', 'password'], status: 'available', estimatedRows: 2 }
          yield { partition: 'secret', fields: ['password'], status: 'blocked' }
        },
        async begin(t, m, from) {
          state.modes.push(m)
          return {
            upper: new Date(clock.now()).toISOString(),
            consistency: 'snapshot',
            ...(from ? { lower: new Date(Date.parse(from.coveredThrough) - 1000).toISOString() } : {}),
          }
        },
        async scan(t, s) {
          state.reads++
          if (state.deny) throw { status: 403 }
          if (state.fail === 'missing') throw { status: 404 }
          if (state.fail === t.partition && origin === input.base_url)
            throw { status: 429, retryAfterMs: 30000 }
          const row = (id: string) => ({
            ...upsert(id),
            fields: { title: state.version },
            proof: {
              ...upsert(id).proof,
              nativeVersion: state.version,
              locator: t.partition + '/' + id + '#title',
            },
          })
          if (!s.page) return { scopeDigest: t.scopeDigest, rows: [], state: 'more', nextPage: 'next' }
          await state.hook()
          return {
            scopeDigest: t.scopeDigest,
            rows: (state.omit ? state.ids.slice(1) : state.ids).map(row),
            state: 'complete',
            completionProof: 'ok',
            checkpoint: { cursor: 'end', coveredThrough: s.window.upper },
          }
        },
        async authorize() {
          return []
        },
        async read() {
          return []
        },
        async decodeEvent() {
          throw Error()
        },
      }
      return new ConnectorRegistry().register(adapter, pins)
    },
    core: {
      current: () => ({ tenant: all, partition: all, instance: all }),
      verifyCompletion: (_t, _s, p) => p.completionProof === 'ok',
    },
    profile: (t) => ({ ...profile, partition: t.partition, now: clock.now() }),
    expected: () => new Map(state.ids.map((id) => [id, state.version])),
  }
  async function discover(second = false) {
    await control()
    const { connection_id } = await bind(
      db,
      second
        ? { ...input, base_url: 'https://b.example.org', secret_ref: 'vault://' + ids.t1 + '/two' }
        : input,
      origins,
    )
    await requestProbe(db, connection_id, 'test')
    expect((await tx((q) => probeNext(q, env)))?.ok).toBe(true)
    await control()
    await requestProbe(db, connection_id, 'discover')
    const discovery_id = String((await tx((q) => probeNext(q, env)))?.discovery_id)
    await control()
    return {
      connection_id,
      discovery_id,
      interval_ms: 3600000,
      selection: ['incident', 'other'].map((partition) => ({ partition, fields: ['title'] })),
    }
  }
  async function create(p: Proposal, reset = false) {
    await control()
    const s = await preview(db, p)
    const { source_id } = await approve(db, p, s.fingerprint, ids.payments, 'demo', clock.now(), reset)
    return { source: source_id, domain: ids.domain, workspace: ids.payments }
  }
  const sync = () => runNext(tx, env)
  const parts = async () => {
    await worker()
    return (await db.query('select * from lake.sync_parts order by partition')).rows
  }
  await control()
  return { db, state, input, discover, env, tx, clock, create, worker, control, sync, parts }
}
it('G2.1 rejects unsafe origins and foreign refs, limits discovery to metadata and invalidates a rotated lease', async () => {
  const f = await fixture()
  for (const base_url of [
    'http://a.example.org',
    'https://other.example.org',
    'https://a.example.org/?token=private',
    'https://127.0.0.1',
  ])
    await expect(bind(f.db, { ...f.input, base_url }, f.env.origins)).rejects.toThrow()
  await expect(
    bind(f.db, { ...f.input, secret_ref: 'vault://' + ids.t2 + '/one' }, f.env.origins),
  ).rejects.toThrow()
  const a = await f.discover()
  expect(JSON.stringify((await f.db.query('select catalog from lake.discovery')).rows)).not.toContain(
    'password',
  )
  expect(await f.sync()).toBeUndefined()
  expect(f.state.reads).toBe(0)
  await f.create(a)
  const lease = await f.tx((q) => claim(q, f.clock.now()))
  await f.control()
  await changeConnection(f.db, a.connection_id, 'rotate', 'vault://' + ids.t1 + '/bad')
  await requestProbe(f.db, a.connection_id, 'test')
  expect((await f.tx((q) => probeNext(q, f.env)))?.ok).toBe(false)
  await expect(f.tx((q) => finish(q, lease!, f.clock.now()))).rejects.toThrow('cancelled')
})
it('G2.2 binds preview, filter and connection, coalesces approvals without grants', async () => {
  const f = await fixture()
  const a = await f.discover(),
    b = await f.discover(true)
  const p = await preview(f.db, a)
  await expect(preview(f.db, { ...a, connection_id: b.connection_id })).rejects.toThrow()
  await expect(
    preview(f.db, { ...a, selection: [{ partition: 'incident', fields: ['password'] }] }),
  ).rejects.toThrow()
  await expect(
    approve(
      f.db,
      { ...a, selection: [{ ...a.selection[0], filterId: 'mine' }] },
      p.fingerprint,
      ids.payments,
      'a',
      0,
    ),
  ).rejects.toThrow()
  expect(await f.create(a)).toEqual(await f.create(a))
  expect((await f.db.query('select * from lake.streams')).rows).toHaveLength(1)
  expect((await f.db.query('select * from lake.source_grants')).rows).toHaveLength(0)
})
it('G2.4 commits verified pages, keeps an ID refresh local and rejects capability drift', async () => {
  const f = await fixture()
  const target = await f.create(await f.discover())
  expect(await f.sync()).toBe('complete')
  const initial = await f.parts()
  f.clock.advance(2000)
  await f.control()
  await refresh(f.db, target, f.clock.now(), '001')
  expect(await f.sync()).toBe('complete')
  expect((await f.parts())[0].checkpoint).toEqual(initial[0].checkpoint)
  await f.control()
  await refresh(f.db, target, f.clock.now())
  expect(await f.sync()).toBe('complete')
  expect(f.state.modes.slice(-2)).toEqual(['delta', 'delta'])
  f.state.delta = false
  f.clock.advance(2000)
  await f.control()
  await refresh(f.db, target, f.clock.now())
  expect(await f.sync()).toBe('scope_changed')
})
it('G2.3 coalesces 100 requests and replay, preserving the signal arriving before finish', async () => {
  const f = await fixture()
  const a = await f.discover(),
    target = await f.create(a)
  expect(await f.sync()).toBe('complete')
  f.clock.advance(5000)
  await f.control()
  for (let i = 0; i < 100; i++) await refresh(f.db, target, f.clock.now())
  const key = Buffer.alloc(32, 1),
    time = f.clock.now()
  const event = async (id: string, valid = true) => {
    const raw = Buffer.from(JSON.stringify({ source: target.source, partition: 'incident', event: id }))
    const mac = createHmac('sha256', key)
      .update(a.connection_id + '.' + time + '.')
      .update(raw)
      .digest('hex')
    return f.tx((q) => webhook(q, a.connection_id, raw, time, valid ? mac : '0'.repeat(64), time, key))
  }
  await expect(event('bad', false)).rejects.toThrow()
  expect(await event('2')).toBe(true)
  expect(await event('2')).toBe(false)
  f.state.hook = async () => {
    f.state.hook = async () => {}
    await event('1')
  }
  expect(await f.sync()).toBe('complete')
  f.clock.advance(1000)
  expect(await f.sync()).toBe('complete')
  expect(await f.sync()).toBeUndefined()
  expect(f.state.reads).toBe(12)
})
it('G2.3 rejects expired leases, cancelled jobs and earlier epochs', async () => {
  const f = await fixture()
  const a = await f.discover(),
    target = await f.create(a)
  const take = () => f.tx((q) => claim(q, f.clock.now()))
  const first = await take()
  f.clock.advance(60001)
  const next = await take()
  await expect(f.tx((q) => finish(q, first!, f.clock.now()))).rejects.toThrow('cancelled')
  await f.control()
  await cancel(f.db, target.source)
  await expect(f.tx((q) => finish(q, next!, f.clock.now()))).rejects.toThrow('cancelled')
  await f.create(a, true)
  const stale = await take()
  await f.create(a, true)
  await expect(f.tx((q) => finish(q, stale!, f.clock.now()))).rejects.toThrow('cancelled')
  expect((await f.db.query('select from lake.reservations where not settled')).rows).toHaveLength(0)
})
it('G2.4 preserves partial progress, honors Retry-After and leaves capacity for another connection', async () => {
  const f = await fixture()
  await f.create(await f.discover())
  f.state.fail = 'other'
  expect(await f.sync()).toBe('throttled')
  const parts = await f.parts()
  expect(parts[0].coverage).toBe('complete')
  expect(parts[1].coverage).toBe('partial')
  expect(parts[1].checkpoint).toBeNull()
  expect(await f.sync()).toBeUndefined()
  await f.create(await f.discover(true))
  expect(await f.sync()).toBe('complete')
  f.clock.advance(30001)
  f.state.fail = ''
  expect(await f.sync()).toBe('complete')
})
it('G2.4 rejects over-budget work before scanning', async () => {
  const f = await fixture()
  await f.create(await f.discover())
  expect(await runNext(f.tx, f.env, { ...defaults, job: { ...defaults.job, requests: 2 } })).toBe('budget')
  expect(f.state.reads).toBe(0)
  expect((await f.parts())[0].checkpoint).toBeNull()
})
it('G2.4 uses inventory without delta and reconciles missed deletes only with a full proof', async () => {
  const f = await fixture()
  f.state.delta = false
  await f.create(await f.discover())
  expect(await f.sync()).toBe('complete')
  const initial = (await f.parts())[0]
  f.clock.advance(3600000)
  f.state.omit = true
  expect(await f.sync()).toBe('incomplete')
  expect((await f.parts())[0].checkpoint).toEqual(initial.checkpoint)
  f.clock.advance(10000)
  f.state.omit = false
  f.state.ids = ['002']
  expect(await f.sync()).toBe('complete')
  expect(f.state.modes.at(-1)).toBe('reconcile')
  expect(Object.keys((await f.parts())[0].manifest as object)).toHaveLength(1)
  f.clock.advance(3600000)
  f.state.deny = true
  expect(await f.sync()).toBe('forbidden')
  expect((await f.parts())[0].coverage).toBe('unknown')
})

it('G2.2 expires discovery and blocks changed selection before opening an adapter', async () => {
  const f = await fixture()
  const a = await f.discover(),
    target = await f.create(a)
  await f.db.query('reset role')
  await f.db.query("update lake.discovery set expires_at=now()-interval '1 minute'")
  await f.db.query('update lake.sources set selection=$2 where source_id=$1', [
    target.source,
    JSON.stringify([{ ...a.selection[0], filterId: 'changed' }]),
  ])
  await f.control()
  await expect(preview(f.db, a)).rejects.toThrow()
  expect(await f.sync()).toBeUndefined()
  expect(f.state.reads).toBe(0)
})
it('G2.4 pauses only A, checks tenant quota and records redacted fixture evidence', async () => {
  const f = await fixture()
  const a = await f.discover(),
    b = await f.discover(true)
  await f.create(a)
  await f.create(b)
  await changeConnection(f.db, a.connection_id, 'pause')
  const approved = await preview(f.db, b)
  expect(
    await runNext(f.tx, f.env, { ...defaults, tenant: { ...defaults.tenant, bytes: 1 } }),
  ).toBeUndefined()
  expect(f.state.reads).toBe(0)
  expect(await f.sync()).toBe('complete')
  const summary = async () =>
    (
      await f.db.query(
        `select partition,coverage,checkpoint->>'coveredThrough' as covered_through
 from lake.sync_parts join lake.streams using(tenant_id,source_id,epoch) where connection_id=$1 order by partition`,
        [b.connection_id],
      )
    ).rows
  const first = await summary()
  f.clock.advance(3600000)
  expect(await f.sync()).toBe('complete')
  const second = await summary()
  const usage = (
    await f.db.query(
      'select generation,requests,bytes,elapsed,settled from lake.reservations order by generation',
    )
  ).rows
  expect(usage).toHaveLength(2)
  expect(usage.every((u) => u.settled)).toBe(true)
  const { mkdir, writeFile } = await import('node:fs/promises')
  await mkdir('artifacts/p2', { recursive: true })
  await writeFile(
    'artifacts/p2/sync.json',
    JSON.stringify(
      {
        fixture: true,
        selection: approved.selection,
        estimate: approved.estimate,
        history: [first, second],
        usage,
        scans: f.state.reads,
      },
      (_, v) => (typeof v === 'bigint' ? String(v) : v),
      2,
    ),
  )
})

it('G2.4 does not turn a 404 into a deletion and recovers from the committed checkpoint', async () => {
  const f = await fixture()
  const t = await f.create(await f.discover())
  expect(await f.sync()).toBe('complete')
  const [before] = await f.parts()
  f.clock.advance(1000)
  await f.control()
  await refresh(f.db, t, f.clock.now())
  f.state.fail = 'missing'
  expect(await f.sync()).toBe('transient')
  const [after] = await f.parts()
  expect(after.manifest).toEqual(before.manifest)
  expect(after.checkpoint).toEqual(before.checkpoint)
  f.state.fail = ''
  f.clock.advance(5000)
  expect(await f.sync()).toBe('complete')
})
it('G2.4 stops between partitions and preserves only the committed one', async () => {
  const f = await fixture()
  const target = await f.create(await f.discover())
  f.state.hook = async () => {
    if (f.state.reads === 4) {
      await f.control()
      await cancel(f.db, target.source)
    }
  }
  expect(await f.sync()).toBe('stale')
  const [first, second] = await f.parts()
  expect(first.checkpoint).toBeTruthy()
  expect(second.checkpoint).toBeNull()
  expect((await f.db.query('select from lake.reservations where not settled')).rows).toHaveLength(0)
})

it('drains explicit jobs without scheduling periodic reads in manual mode', async () => {
  const f = await fixture()
  await f.create(await f.discover())
  const manual = () => runNext(f.tx, f.env, undefined, false)
  expect(await manual()).toBe('complete')
  f.clock.advance(3600001)
  const reads = f.state.reads
  expect(await manual()).toBeUndefined()
  expect(f.state.reads).toBe(reads)
  expect(await f.sync()).toBe('complete')
  expect(f.state.reads).toBeGreaterThan(reads)
})
