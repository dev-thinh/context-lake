import { isDeepStrictEqual } from 'node:util'
import type { Checkpoint, Key, Mode, Page, Scan } from '../sources/contract.js'
import type { Sdk } from './sdk.js'
import { ConnectorError, ensure } from './validation.js'

const mandatory = [
  'discovery',
  'short',
  'empty',
  'loop',
  'duplicate',
  '403',
  '429',
  'scope',
  'aclChange',
  'expired',
  'missing',
  'timeout',
  'abort',
  'partial',
] as const
const conditional = ['delta', 'inventory', 'explicitDeletes', 'verify', 'historicalRead', 'events'] as const
type Scenario =
  | (typeof mandatory)[number]
  | (typeof conditional)[number]
  | 'expiredCursor'
  | 'wrongVersion'
  | 'unprovenDelete'
const operations = ['probe', 'discover', 'begin', 'scan', 'authorize', 'read', 'decodeEvent'] as const
type Operation = (typeof operations)[number]

// Each provider supplies its own controlled transport, authorization evidence
// and terminal page journal. The assertions and report format stay shared.
export interface ContractFixture {
  sdk: Sdk
  keys: [Key, Key]
  actor: string
  nativeRef: string
  event: Uint8Array
  from: Checkpoint
  calls: Operation[]
  abort(): void
  expire(): void
}
export type ContractCases = (scenario: Scenario) => ContractFixture

async function first(sdk: Sdk, mode: Mode = 'full', from?: Checkpoint) {
  const window = await sdk.begin(mode, from)
  const request: Scan = { mode, window, ...(from && { from }) }
  return { request, page: await sdk.scan(request) }
}

function upsert(page: Page, key: Key) {
  const row = page.rows[0]
  ensure(page.rows.length === 1 && row.op === 'upsert' && isDeepStrictEqual(row.key, key))
  return row
}

async function exercise(scenario: Scenario, fixture: ContractFixture) {
  const { sdk, keys, actor, from, nativeRef, event } = fixture
  const [key, second] = keys
  switch (scenario) {
    case 'discovery': {
      await sdk.probe()
      const parts = []
      for await (const part of sdk.discover()) parts.push(part)
      ensure(parts.some((p) => p.status === 'available'))
      return
    }
    case 'timeout':
    case 'abort': {
      const next = sdk.discover().next()
      if (scenario === 'timeout') fixture.expire()
      else fixture.abort()
      await next
      return
    }
    case 'short':
    case 'delta':
    case 'loop': {
      const { request, page } = scenario === 'delta' ? await first(sdk, 'delta', from) : await first(sdk)
      ensure(page.state === 'more')
      const a = upsert(page, key)
      const last = await sdk.scan({ ...request, page: page.nextPage })
      ensure(last.state === 'complete')
      const b = upsert(last, second)
      if (scenario === 'delta') ensure(a.proof.observedAt === b.proof.observedAt)
      return
    }
    case 'expiredCursor':
      await first(sdk, 'delta', from)
      return
    case 'inventory': {
      const { page } = await first(sdk, 'reconcile')
      ensure(
        page.state === 'complete' &&
          page.rows.length === 2 &&
          keys.every((k) => page.rows.some((row) => isDeepStrictEqual(k, row.key))),
      )
      return
    }
    case 'events': {
      const signal = await sdk.decodeEvent(event)
      ensure(signal.externalId === key.externalId && signal.action === 'acl')
      ensure(isDeepStrictEqual(signal, await sdk.decodeEvent(event)))
      return
    }
    case 'verify':
    case 'historicalRead':
    case 'wrongVersion': {
      const rows = await sdk.read(keys, actor, scenario === 'verify' ? undefined : nativeRef)
      ensure(
        rows.length === 2 &&
          rows.every(
            (r, i) =>
              isDeepStrictEqual(r.key, keys[i]) &&
              (scenario === 'verify' || r.proof.nativeVersion === nativeRef),
          ),
      )
      return
    }
    case 'expired':
    case 'missing': {
      const decisions = await sdk.authorize(actor, [key])
      ensure(decisions.length === 1 && decisions[0].decision === 'unknown')
      return
    }
    case 'aclChange': {
      const previous = upsert((await first(sdk)).page, key)
      const next = upsert((await first(sdk)).page, key)
      ensure(
        isDeepStrictEqual(previous.fields, next.fields) && previous.access.version !== next.access.version,
      )
      return
    }
    default: {
      const { page } = await first(sdk)
      if (scenario === 'empty') ensure(page.state === 'complete' && page.rows.length === 0)
      if (scenario === 'duplicate') upsert(page, key)
      if (scenario === 'partial') ensure(page.state === 'partial' && page.faults[0].code === 'transient')
      if (scenario === 'explicitDeletes')
        ensure(
          page.state === 'complete' &&
            page.rows.length === 1 &&
            page.rows[0].op === 'delete' &&
            isDeepStrictEqual(page.rows[0].key, key),
        )
    }
  }
}

const failures: Partial<Record<Scenario, ConnectorError['code']>> = {
  loop: 'bad_cursor',
  '403': 'forbidden',
  '429': 'throttled',
  scope: 'scope_changed',
  expired: 'forbidden',
  timeout: 'budget',
  abort: 'cancelled',
  expiredCursor: 'bad_cursor',
  wrongVersion: 'invalid_data',
  unprovenDelete: 'invalid_data',
}

export async function runConformance(factory: ContractCases) {
  const {
    sdk: { provider, capabilities },
  } = factory('discovery')
  const scenarios: Scenario[] = [...mandatory, ...conditional]
  if (capabilities.delta) scenarios.push('expiredCursor')
  if (capabilities.historicalRead) scenarios.push('wrongVersion')
  if (capabilities.explicitDeletes) scenarios.push('unprovenDelete')
  const trace: { scenario: Scenario; operation: Operation }[] = []
  const cases = []
  for (const scenario of scenarios) {
    const flag = conditional.find((f) => f === scenario)
    const expected = flag && !capabilities[flag] ? 'unsupported' : (failures[scenario] ?? 'ok')
    let passed = false
    try {
      const fixture = factory(scenario)
      const { sdk, calls } = fixture
      if (sdk.provider !== provider || !isDeepStrictEqual(sdk.capabilities, capabilities)) throw Error()
      try {
        await exercise(scenario, fixture)
        passed = expected === 'ok'
      } catch (e) {
        passed =
          e instanceof ConnectorError &&
          e.code === expected &&
          (scenario !== '429' || e.retryAfterMs === 250) &&
          (expected !== 'unsupported' || scenario === 'explicitDeletes' || calls.length === 0)
      }
      for (const operation of calls) {
        if (operations.includes(operation)) trace.push({ scenario, operation })
        else passed = false
      }
    } catch {
      /* a fixture failure cannot count as expected rejection */
    }
    cases.push({ scenario, expected, passed })
  }
  return { provider, capabilities, cases, trace, passed: cases.every((c) => c.passed) }
}
