import { isDeepStrictEqual } from 'node:util'
import { digest } from '../resources/normalize.js'
import type {
  Access,
  Checkpoint,
  Context,
  Decision,
  Key,
  Mode,
  Page,
  Part,
  Row,
  Scan,
  Target,
} from '../sources/contract.js'
import { effectiveCapabilities, type Limits } from './capabilities.js'
import type { Pins, Registration } from './registry.js'
import {
  checkAccess,
  checkCheckpoint,
  checkPage,
  checkPart,
  checkWindow,
  ConnectorError,
  ensure,
  id,
  keyId,
  names,
  object,
  sourceError,
} from './validation.js'

type Terminal = Extract<Page, { state: 'complete' }>
export interface Core {
  clock: { now(): number; schedule(callback: () => void, delay: number): () => void }
  // Return undefined when the binding, epoch, policy or pinned configuration is stale.
  current(t: Target, pins: Pins): Limits | undefined
  // Core validates the partition schema, locators and independent deletion evidence.
  // Throw on quarantined data or conflicting duplicates. Preserve unavailable rows.
  validateRows(rows: readonly unknown[], t: Target): readonly Row[]
  verifyCompletion(t: Target, scan: Scan, terminal: Terminal, cursors: readonly string[]): boolean
  allowedFields(t: Target, actor: string, key: Key, access: Access): readonly string[]
}

function context(t: Context, signal: AbortSignal): Context {
  const { tenantId, connectionId, configVersion, accessDomainId, deadlineMs, maxRows, maxBytes } = t
  return Object.freeze({
    tenantId,
    connectionId,
    configVersion,
    accessDomainId,
    deadlineMs,
    maxRows,
    maxBytes,
    signal,
  })
}

function keyed<T extends { key: Key }>(rows: readonly T[], expected: ReadonlySet<string>) {
  ensure(Array.isArray(rows))
  const found = new Map<string, T>()
  for (const row of rows) {
    ensure(row && typeof row === 'object')
    const k = keyId(row.key)
    ensure(expected.has(k) && !found.has(k))
    found.set(k, row)
  }
  return found
}

function transport<C extends Context>(t: C, clock: Core['clock'], current: () => boolean) {
  function check() {
    ensure(!t.signal.aborted, 'cancelled')
    ensure(
      Number.isSafeInteger(t.deadlineMs) &&
        t.deadlineMs > clock.now() &&
        [t.maxRows, t.maxBytes].every((n) => Number.isSafeInteger(n) && n > 0),
      'budget',
    )
    try {
      if (current()) return
    } catch {
      /* fail closed */
    }
    throw new ConnectorError('scope_changed')
  }

  // Race even non-cooperative providers. Use a separate abort controller so an
  // adapter cannot see an arbitrary reason attached to a caller's AbortSignal.
  async function call<T>(fn: (bound: C) => Promise<T>, controller = new AbortController()): Promise<T> {
    check()
    let stop!: (error: ConnectorError) => void
    const interrupted = new Promise<never>((_, reject) => {
      stop = reject
    })
    const cancel = () => {
      stop(new ConnectorError('cancelled'))
      controller.abort()
    }
    t.signal.addEventListener('abort', cancel, { once: true })
    const clear = clock.schedule(
      () => {
        stop(new ConnectorError('budget'))
        controller.abort()
      },
      Math.min(t.deadlineMs - clock.now(), 2_147_483_647),
    )
    try {
      const bound = Object.freeze({ ...t, signal: controller.signal })
      const pending = (async () => {
        try {
          return await fn(bound)
        } catch (error) {
          throw sourceError(error)
        }
      })()
      const result = await Promise.race([pending, interrupted])
      check()
      try {
        const copy = structuredClone(result)
        ensure(Buffer.byteLength(JSON.stringify(copy)) <= t.maxBytes, 'budget')
        return copy
      } catch (error) {
        if (error instanceof ConnectorError) throw error
        throw new ConnectorError('invalid_data')
      }
    } finally {
      clear()
      t.signal.removeEventListener('abort', cancel)
    }
  }

  return { check, call }
}

interface DiscoveryPolicy {
  clock: Core['clock']
  current(c: Context, pins: Pins): boolean
}

export function createDiscovery(
  entry: Registration,
  input: Context,
  policy: DiscoveryPolicy,
  scopeDigest?: string,
) {
  const t = context(input, input.signal)
  ensure([t.tenantId, t.connectionId, t.configVersion, t.accessDomainId].every(id))
  const { adapter, implementation, normalization } = entry
  const pins = Object.freeze({ implementation, normalization })
  const { call } = transport(t, policy.clock, () => policy.current(t, pins) === true)

  async function probe() {
    const result = await call((b) => adapter.probe(context(b, b.signal)))
    object(result, ['containerId', 'scopeDigest'])
    ensure(id(result.containerId) && id(result.scopeDigest))
    if (scopeDigest !== undefined) ensure(result.scopeDigest === scopeDigest, 'scope_changed')
    return result
  }

  async function* discover(): AsyncGenerator<Part> {
    const controller = new AbortController()
    let iterator: AsyncIterator<Part> | undefined
    const seen = new Set<string>()
    let bytes = 0
    try {
      while (true) {
        const next = await call(async (b) => {
          iterator ??= adapter.discover(context(b, b.signal))[Symbol.asyncIterator]()
          return iterator.next()
        }, controller)
        if (next.done) return
        checkPart(next.value)
        ensure(!seen.has(next.value.partition))
        seen.add(next.value.partition)
        bytes += Buffer.byteLength(JSON.stringify(next.value))
        ensure(seen.size <= t.maxRows && bytes <= t.maxBytes, 'budget')
        yield next.value
      }
    } finally {
      controller.abort()
      // A provider blocked inside next() can also block return().
      void Promise.resolve()
        .then(() => iterator?.return?.())
        .catch(() => {})
    }
  }

  return Object.freeze({ probe, discover })
}

export type Sdk = ReturnType<typeof createSdk>

export function createSdk(entry: Registration, target: Target, core: Core) {
  const { adapter, implementation, normalization } = entry
  const pins = Object.freeze({ implementation, normalization })
  const { sourceId, epoch, partition, fields, filterVersion, scopeDigest } = target
  const base = context(target, target.signal)
  names(fields)
  ensure(
    [
      sourceId,
      epoch,
      partition,
      filterVersion,
      scopeDigest,
      base.tenantId,
      base.connectionId,
      base.configVersion,
      base.accessDomainId,
    ].every(id),
  )
  const t = Object.freeze({
    ...base,
    sourceId,
    epoch,
    partition,
    filterVersion,
    scopeDigest,
    fields: Object.freeze([...fields]),
  })
  const { clock } = core

  function current() {
    try {
      const limits = core.current(t, pins)
      if (limits) return effectiveCapabilities(adapter.capabilities, limits)
    } catch {
      /* deny on an unavailable or incompatible binding */
    }
    throw new ConnectorError('scope_changed')
  }
  const capabilities = current()

  const isCurrent = () => isDeepStrictEqual(current(), capabilities)
  const { check, call } = transport(t, clock, isCurrent)
  const { probe, discover } = createDiscovery(entry, t, { clock, current: isCurrent }, scopeDigest)

  function validateRows(raw: readonly Row[]) {
    ensure(Array.isArray(raw))
    ensure(raw.length <= t.maxRows, 'budget')
    if (!capabilities.explicitDeletes) ensure(!raw.some((r) => r?.op === 'delete'), 'unsupported')
    let rows
    try {
      rows = core.validateRows(raw, t)
    } catch {
      throw new ConnectorError('invalid_data')
    }
    ensure(Array.isArray(rows) && rows.length <= raw.length)
    for (const row of rows) {
      ensure(row && ['upsert', 'unavailable', 'delete'].includes(row.op))
      keyId(row.key)
      if (row.op === 'upsert') {
        checkAccess(row.access, clock.now())
        ensure(row.fields && Object.keys(row.fields).every((f) => t.fields.includes(f)))
      } else if (row.op === 'delete') ensure(capabilities.explicitDeletes, 'unsupported')
    }
    return rows as readonly Row[]
  }

  function checkMode(mode: Mode) {
    ensure(['initial', 'delta', 'full', 'reconcile'].includes(mode))
    if (mode === 'delta') ensure(capabilities.delta, 'unsupported')
    if (mode === 'reconcile') ensure(capabilities.inventory, 'unsupported')
  }

  // A session owns a single ordered page chain. It never commits a checkpoint.
  let expected: Scan | undefined
  let busy = false
  const cursors = new Set<string>()
  const fingerprints = new Map<string, string>()
  const pageDigests: string[] = []
  function verifyPages(pages: readonly Page[], target: Target) {
    check()
    return (
      !busy &&
      !expected &&
      pages.length > 0 &&
      pages.length === pageDigests.length &&
      target.tenantId === t.tenantId &&
      target.sourceId === sourceId &&
      target.epoch === epoch &&
      target.connectionId === t.connectionId &&
      target.configVersion === t.configVersion &&
      target.partition === partition &&
      target.filterVersion === filterVersion &&
      target.scopeDigest === scopeDigest &&
      target.accessDomainId === t.accessDomainId &&
      isDeepStrictEqual(target.fields, t.fields) &&
      pages.every((page, i) => digest(page) === pageDigests[i])
    )
  }
  let unavailable = false
  let count = 0
  let bytes = 0

  async function begin(mode: Mode, from?: Checkpoint) {
    checkMode(mode)
    ensure(!busy && !expected, 'incomplete')
    ensure(mode !== 'delta' || from, 'bad_cursor')
    if (from) checkCheckpoint(from)
    const checkpoint = from && { ...from }
    busy = true
    try {
      const window = await call((b) => adapter.begin(b, mode, checkpoint && Object.freeze(checkpoint)))
      checkWindow(window, checkpoint)
      expected = { mode, window: Object.freeze(window), ...(checkpoint && { from: checkpoint }) }
      count = bytes = 0
      cursors.clear()
      fingerprints.clear()
      pageDigests.length = 0
      unavailable = false
      return window
    } finally {
      busy = false
    }
  }

  async function scan(input: Scan): Promise<Page> {
    checkMode(input.mode)
    ensure(!busy && expected && isDeepStrictEqual(input, expected), 'bad_cursor')
    const request = Object.freeze(expected)
    busy = true
    try {
      ensure(count < t.maxRows && bytes < t.maxBytes, 'budget')
      const page = await call((b) =>
        adapter.scan(
          Object.freeze({
            ...b,
            maxRows: b.maxRows - count,
            maxBytes: b.maxBytes - bytes,
          }),
          request,
        ),
      )
      checkPage(page, scopeDigest)
      count += page.rows.length
      bytes += Buffer.byteLength(JSON.stringify(page))
      ensure(count <= t.maxRows && bytes <= t.maxBytes, 'budget')
      page.rows = validateRows(page.rows).filter((row) => {
        const key = keyId(row.key)
        if (row.op === 'unavailable') unavailable = true
        const fingerprint = digest(
          row.op === 'unavailable'
            ? [row.op, row.reason]
            : [
                row.op,
                row.proof.nativeVersion,
                row.proof.locator,
                row.op === 'delete'
                  ? row.deletionProof
                  : [
                      row.fields,
                      row.contentRef,
                      row.access.version,
                      row.access.policyRef,
                      row.access.validUntil,
                    ],
              ],
        )
        const prior = fingerprints.get(key)
        ensure(!prior || prior === fingerprint)
        fingerprints.set(key, fingerprint)
        return !prior
      })
      if (page.state === 'more') {
        ensure(!cursors.has(page.nextPage), 'bad_cursor')
        cursors.add(page.nextPage)
        expected = { ...request, page: page.nextPage }
      } else {
        if (page.state === 'complete') {
          ensure(!unavailable, 'incomplete')
          ensure(page.checkpoint.coveredThrough === request.window.upper, 'incomplete')
          let proven = false
          try {
            proven = core.verifyCompletion(t, request, page, [...cursors])
          } catch {
            /* fail closed */
          }
          ensure(proven === true, 'incomplete')
        }
        expected = undefined
      }
      check()
      pageDigests.push(digest(page))
      return page
    } catch (error) {
      expected = undefined
      throw error
    } finally {
      busy = false
    }
  }

  async function authorize(actor: string, input: readonly Key[]): Promise<readonly Decision[]> {
    ensure(id(actor) && Array.isArray(input) && input.length > 0)
    ensure(input.length <= t.maxRows, 'budget')
    const keys = Object.freeze(
      input.map((k) => {
        keyId(k)
        return Object.freeze({ ...k })
      }),
    )
    const wanted = new Set(keys.map(keyId))
    ensure(wanted.size === keys.length)
    const results = keyed(await call((b) => adapter.authorize(b, actor, keys)), wanted)
    return keys.map((key) => {
      const decision = results.get(keyId(key))
      if (!decision) return { decision: 'unknown', key }
      if (decision.decision !== 'allow') {
        object(decision, ['decision', 'key'])
        ensure(['deny', 'unknown'].includes(decision.decision))
        return decision
      }
      object(decision, ['decision', 'key', 'access', 'fields'])
      names(decision.fields)
      checkAccess(decision.access, clock.now())
      let lake: readonly string[]
      try {
        lake = core.allowedFields(t, actor, key, decision.access)
      } catch {
        throw new ConnectorError('forbidden')
      }
      const allowed = decision.fields.filter((f) => t.fields.includes(f) && lake.includes(f))
      return allowed.length ? { ...decision, fields: allowed } : { key, decision: 'deny' }
    })
  }

  async function read(input: readonly Key[], actor: string, nativeRef?: string) {
    ensure(nativeRef === undefined ? capabilities.verify : capabilities.historicalRead, 'unsupported')
    if (nativeRef !== undefined) ensure(id(nativeRef))
    const before = await authorize(actor, input)
    ensure(
      before.every((d) => d.decision === 'allow'),
      'forbidden',
    )
    const keys = Object.freeze(before.map((d) => Object.freeze({ ...d.key })))
    const wanted = new Set(keys.map(keyId))
    const raw = await call((b) => adapter.read!(b, keys, actor, nativeRef))
    ensure(keyed(raw, wanted).size === wanted.size, 'forbidden')
    const rows = keyed(validateRows(raw), wanted)
    const after = await authorize(actor, keys)
    check()
    return after.map((decision, index) => {
      const row = rows.get(keyId(decision.key))
      ensure(row?.op === 'upsert', 'forbidden')
      if (nativeRef !== undefined) ensure(row.proof.nativeVersion === nativeRef)
      for (const grant of [before[index], decision]) {
        ensure(
          grant.decision === 'allow' &&
            grant.access.policyRef === row.access.policyRef &&
            grant.access.version === row.access.version &&
            Object.keys(row.fields).every((f) => grant.fields.includes(f)),
          'forbidden',
        )
        checkAccess(grant.access, clock.now())
      }
      checkAccess(row.access, clock.now())
      return row
    })
  }

  async function decodeEvent(authenticatedBody: Uint8Array) {
    ensure(capabilities.events, 'unsupported')
    ensure(authenticatedBody instanceof Uint8Array && authenticatedBody.byteLength > 0)
    ensure(authenticatedBody.byteLength <= t.maxBytes, 'budget')
    const event = await call((b) => adapter.decodeEvent!(context(b, b.signal), authenticatedBody.slice()))
    object(event, ['eventId', 'partition', 'externalId', 'action'])
    ensure(event.partition === partition, 'scope_changed')
    ensure(
      id(event.eventId) &&
        id(event.externalId) &&
        ['create', 'update', 'delete', 'acl'].includes(event.action),
    )
    return event
  }

  return Object.freeze({
    provider: adapter.provider,
    capabilities,
    probe,
    discover,
    begin,
    scan,
    verifyPages,
    authorize,
    read,
    decodeEvent,
  })
}
