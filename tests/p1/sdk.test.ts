import { describe, expect, it } from 'vitest'
import type { Page, PullConnector, Row } from '../../src/sources/contract.js'
import { ConnectorRegistry } from '../../src/connectors/registry.js'
import { createDiscovery, createSdk } from '../../src/connectors/sdk.js'
import { fakeClock } from '../fixtures/fake-clock.js'
import {
  all,
  baseline,
  core,
  end,
  key,
  pins,
  provider,
  row,
  sdkFor,
  target,
  upper,
  windowSpec,
} from '../fixtures/provider.js'

describe('static registration', () => {
  it('only indexes the approved module and snapshots its capabilities and versions', async () => {
    const registry = new ConnectorRegistry()
    let calls = 0
    const a = provider({
      async probe() {
        calls++
        return { containerId: 'a', scopeDigest: 'scope' }
      },
    })
    const entry = registry.register(a, pins)
    registry.register(provider({ provider: 'second', capabilities: all }), pins)
    expect(calls).toBe(0)
    expect(registry.get(a.provider, '1')).toBe(entry)
    expect(entry.implementation).toBe('1')
    expect(entry.normalization).toBe('1')
    expect(() => registry.register(a, pins)).toThrow()
    expect(() => registry.get(a.provider, '2')).toThrow()
    Object.assign(a, { provider: 'changed', capabilities: all })
    const sdk = createSdk(entry, target(), core())
    expect(sdk.capabilities.delta).toBe(false)
    expect(await sdk.probe()).toEqual({ containerId: 'a', scopeDigest: 'scope' })
  })

  it.each([
    { contractVersion: '2' },
    { provider: 'file' },
    { authorize: undefined },
    { write: () => {} },
    { capabilities: { ...baseline, acl: 'local' } },
    { capabilities: { ...baseline, invented: true } },
    { capabilities: { ...baseline, delta: 'false' } },
    { capabilities: all, read: undefined },
    { capabilities: all, decodeEvent: undefined },
  ])('rejects incompatible declarations before I/O %j', (patch) => {
    const adapter = { ...provider(), ...patch } as PullConnector
    expect(() => new ConnectorRegistry().register(adapter, pins)).toThrow()
  })
})

describe('read-only SDK', () => {
  it.each([true, false])('checks repeats across separate pages, conflict=%s', async (conflict) => {
    const sdk = sdkFor(
      provider({
        async scan(_t, s) {
          if (!s.page) return { state: 'more', rows: [row()], scopeDigest: 'scope', nextPage: 'p2' }
          return end([conflict ? { ...row(), fields: { title: 'different' } } : row()])
        },
      }),
    )
    const window = await sdk.begin('full')
    await sdk.scan({ window, mode: 'full' })
    const last = sdk.scan({ mode: 'full', window, page: 'p2' })
    if (conflict) await expect(last).rejects.toMatchObject({ code: 'invalid_data' })
    else expect((await last).rows).toHaveLength(0)
  })
  it('preserves valid and unavailable rows with partial faults and never accepts them as complete', async () => {
    const rows: Row[] = [row(), { op: 'unavailable', key: row('002').key, reason: 'acl' }]
    const partial: Page = {
      state: 'partial',
      scopeDigest: 'scope',
      rows,
      faults: [{ code: 'forbidden', correlationId: 'corr' }],
    }
    const sdk = sdkFor(
      provider({
        async scan() {
          return partial
        },
      }),
    )
    expect(await sdk.scan({ mode: 'full', window: await sdk.begin('full') })).toEqual(partial)
    const bad = sdkFor(
      provider({
        async scan() {
          return end(rows)
        },
      }),
    )
    await expect(bad.scan({ mode: 'full', window: await bad.begin('full') })).rejects.toMatchObject({
      code: 'incomplete',
    })
  })
  it('probes and discovers with a connection before a source exists', async () => {
    const { tenantId, connectionId, configVersion, accessDomainId, deadlineMs, maxRows, maxBytes, signal } =
      target()
    const connection = {
      tenantId,
      connectionId,
      configVersion,
      accessDomainId,
      deadlineMs,
      maxRows,
      maxBytes,
      signal,
    }
    const entry = new ConnectorRegistry().register(provider(), pins)
    const sdk = createDiscovery(entry, connection, { clock: fakeClock(), current: (c) => !('sourceId' in c) })
    expect((await sdk.probe()).containerId).toBe('container')
    expect((await sdk.discover().next()).value).toMatchObject({ partition: 'incident' })
    expect(sdk).not.toHaveProperty('scan')
  })

  it('keeps the target field allowlist pinned even if the caller edits its array', async () => {
    const fields = ['title']
    const sdk = sdkFor(
      provider({
        async scan() {
          return end([{ ...row(), fields: { script: 'hidden' } }])
        },
      }),
      target({ fields }),
    )
    fields.push('script')
    await expect(sdk.scan({ mode: 'full', window: await sdk.begin('full') })).rejects.toMatchObject({
      code: 'invalid_data',
    })
  })

  it('refuses additional I/O after consuming the row budget', async () => {
    let reads = 0
    const sdk = sdkFor(
      provider({
        async scan() {
          reads++
          return { rows: [row()], scopeDigest: 'scope', state: 'more', nextPage: 'n' }
        },
      }),
      target({ maxRows: 1 }),
    )
    const window = await sdk.begin('full')
    await sdk.scan({ mode: 'full', window })
    await expect(sdk.scan({ mode: 'full', window, page: 'n' })).rejects.toMatchObject({ code: 'budget' })
    expect(reads).toBe(1)
  })

  it('requires independent journal evidence even for a genuine terminal token', async () => {
    const sdk = sdkFor(
      provider(),
      target(),
      core({
        verifyCompletion: (_t, _scan, terminal, pages) =>
          terminal.completionProof === 'terminal' && pages.length === 2,
      }),
    )
    await expect(sdk.scan({ mode: 'full', window: await sdk.begin('full') })).rejects.toMatchObject({
      code: 'incomplete',
    })
  })

  it('intersects instance, partition and tenant policy and refuses before I/O', async () => {
    let calls = 0
    const fail = async () => {
      calls++
      throw Error('unexpected I/O')
    }
    const sdk = sdkFor(
      provider({ capabilities: all, begin: fail, read: fail, authorize: fail, decodeEvent: fail }),
      target(),
      core({
        current: () => ({
          instance: { ...all, delta: false },
          partition: { ...all, inventory: false, events: false },
          tenant: { ...all, verify: false, historicalRead: false },
        }),
      }),
    )
    for (const result of [
      sdk.begin('delta'),
      sdk.begin('reconcile'),
      sdk.read([key], 'actor'),
      sdk.read([key], 'actor', 'v1'),
      sdk.decodeEvent(new Uint8Array([1])),
    ]) {
      await expect(result).rejects.toMatchObject({ code: 'unsupported' })
    }
    expect(calls).toBe(0)
    expect(() =>
      sdkFor(
        provider(),
        target(),
        core({
          current: () => ({
            tenant: { ...all, acl: 'delegated' },
            partition: all,
            instance: all,
          }),
        }),
      ),
    ).toThrow()
  })

  it('exposes only frozen context and checks configuration and scope again after I/O', async () => {
    let live = true
    let context: unknown
    const sdk = sdkFor(
      provider({
        async probe(c) {
          context = c
          live = false
          return { containerId: 'a', scopeDigest: 'scope' }
        },
      }),
      { ...target(), secret: 'private' } as ReturnType<typeof target>,
      core({ current: () => (live ? { tenant: all, instance: all, partition: all } : undefined) }),
    )
    await expect(sdk.probe()).rejects.toMatchObject({ code: 'scope_changed' })
    expect(context).toMatchObject({ configVersion: '1', maxRows: 10, connectionId: 'cn' })
    expect(Object.isFrozen(context)).toBe(true)
    expect(context).not.toHaveProperty('secret')
    expect(context).not.toHaveProperty('sourceId')
  })

  it.each(['abort', 'timeout'])('stops hung discovery on %s and propagates cancellation', async (reason) => {
    const clock = fakeClock()
    const controller = new AbortController()
    let signal: AbortSignal | undefined
    const sdk = sdkFor(
      provider({
        async *discover(c) {
          signal = c.signal
          await new Promise<void>(() => {})
        },
      }),
      target({ signal: controller.signal }),
      core({ clock }),
    )
    const pending = sdk.discover().next()
    await Promise.resolve()
    if (reason === 'abort') controller.abort()
    else clock.advance(1_001)
    await expect(pending).rejects.toMatchObject({ code: reason === 'abort' ? 'cancelled' : 'budget' })
    expect(signal?.aborted).toBe(true)
  })

  it('stops exhausted and cancelled calls before the provider and filters raw errors', async () => {
    let calls = 0
    const adapter = provider({
      async probe() {
        calls++
        throw Error('private body')
      },
    })
    for (const t of [
      target({ signal: AbortSignal.abort() }),
      target({ deadlineMs: 1 }),
      target({ maxRows: 0 }),
    ]) {
      await expect(sdkFor(adapter, t).probe()).rejects.toBeDefined()
    }
    expect(calls).toBe(0)
    await expect(sdkFor(adapter).probe()).rejects.toMatchObject({ code: 'transient' })
    await sdkFor(adapter)
      .probe()
      .catch((error) => expect(JSON.stringify(error)).not.toContain('private'))
  })

  it.each([
    [{ state: 'complete', completionProof: 'forged' }, 'incomplete'],
    [{ nextPage: 'also-more' }, 'invalid_data'],
    [{ scopeDigest: 'other' }, 'scope_changed'],
    [{ checkpoint: { cursor: 'ok', coveredThrough: '2026-02-30T00:00:00Z' } }, 'invalid_data'],
    [{ state: 'partial', faults: [] }, 'invalid_data'],
    [{ rows: [row('a'), row('b')] }, 'budget'],
    [{ rows: [row('a'.repeat(5000))] }, 'budget'],
    [{ rows: [{ ...row(), fields: { secret: 'unsafe' } }] }, 'invalid_data'],
    [{ rows: [{ ...row(), proof: { ...row().proof, locator: 'other/001' } }] }, 'invalid_data'],
    [{ rows: [{ ...row(), access: { ...row().access, policyRef: 'self' } }] }, 'invalid_data'],
    [{ rows: [{ ...row(), op: 'delete', deletionProof: 'yes' }] }, 'unsupported'],
  ] as const)('rejects invalid page or proof %#', async (patch, code) => {
    const sdk = sdkFor(
      provider({
        async scan() {
          return { ...end([]), ...patch } as Page
        },
      }),
      target({ maxRows: 1, maxBytes: 2000 }),
    )
    const window = await sdk.begin('full')
    await expect(sdk.scan({ mode: 'full', window })).rejects.toMatchObject({ code })
  })

  it('enforces the pinned window and the next page chain before fetching', async () => {
    let calls = 0
    const sdk = sdkFor(
      provider({
        async scan() {
          calls++
          return { state: 'more', nextPage: 'cursor-a', scopeDigest: 'scope', rows: [] }
        },
      }),
    )
    const window = await sdk.begin('full')
    await expect(
      sdk.scan({ mode: 'full', window: { ...window, upper: '2030-01-01T00:00:00Z' } }),
    ).rejects.toMatchObject({ code: 'bad_cursor' })
    await sdk.scan({ mode: 'full', window })
    await expect(sdk.scan({ mode: 'full', window, page: 'cursor-b' })).rejects.toMatchObject({
      code: 'bad_cursor',
    })
    expect(calls).toBe(1)
  })

  it('rejects malformed probe, discovery, window, event and partial fault envelopes', async () => {
    const sdk = sdkFor(
      provider({
        capabilities: all,
        async probe() {
          return { scopeDigest: 'scope', containerId: '', secret: 'bad' }
        },
        async *discover() {
          yield { partition: 'p', fields: ['f', 'f'], status: 'available' }
        },
        async begin() {
          return { ...windowSpec, lower: upper }
        },
        async decodeEvent() {
          return { eventId: 'e', partition: 'other', externalId: 'e', action: 'acl' }
        },
      }),
    )
    for (const result of [
      sdk.probe(),
      sdk.discover().next(),
      sdk.begin('full'),
      sdk.decodeEvent(new Uint8Array([1])),
    ]) {
      await expect(result).rejects.toBeDefined()
    }
    const broken = sdkFor(
      provider({
        async scan() {
          return {
            state: 'partial',
            scopeDigest: 'scope',
            rows: [],
            faults: [{ code: 'throttled', correlationId: 'e', retryAfterMs: -1 }],
          }
        },
      }),
    )
    await expect(broken.scan({ mode: 'full', window: await broken.begin('full') })).rejects.toMatchObject({
      code: 'invalid_data',
    })
  })

  it('checks authorization before and after the targeted read and blocks revoked fields', async () => {
    let checks = 0
    const sdk = sdkFor(
      provider({ capabilities: all }),
      target(),
      core({ allowedFields: () => (++checks === 1 ? ['title'] : []) }),
    )
    await expect(sdk.read([key], 'actor')).rejects.toMatchObject({ code: 'forbidden' })
    expect(checks).toBeGreaterThanOrEqual(2)
  })

  it('requires per-key authorization even for full-only providers', async () => {
    const sdk = sdkFor(
      provider({
        async authorize() {
          return []
        },
      }),
    )
    expect(await sdk.authorize('actor', [key])).toEqual([{ decision: 'unknown', key }])
    await expect(sdk.authorize('actor', [key, key])).rejects.toMatchObject({ code: 'invalid_data' })
  })

  it.each([[], [row(), row()], [row('foreign')]])(
    'rejects missing/duplicate/extra read rows %#',
    async (...rows) => {
      const sdk = sdkFor(
        provider({
          capabilities: all,
          async read() {
            return rows as Row[]
          },
        }),
      )
      await expect(sdk.read([key], 'actor')).rejects.toBeDefined()
    },
  )

  it('requires a live authorization lease matching returned data', async () => {
    const sdk = sdkFor(
      provider({
        capabilities: all,
        async read() {
          return [{ ...row(), access: { ...row().access, version: 'old' } }]
        },
      }),
    )
    await expect(sdk.read([key], 'actor')).rejects.toMatchObject({ code: 'forbidden' })
  })
})
