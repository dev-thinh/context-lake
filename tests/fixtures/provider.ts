import type {
  Capabilities,
  PullConnector,
  Row,
  Target,
  Page,
  WindowSpec,
} from '../../src/sources/contract.js'
import { ConnectorRegistry } from '../../src/connectors/registry.js'
import { createSdk, type Core } from '../../src/connectors/sdk.js'
import { checkedRows } from '../../src/resources/normalize.js'
import { fakeClock, now } from './fake-clock.js'

export const pins = { implementation: '1', normalization: '1' }
export const upper = '2026-01-01T00:00:00Z'
export const windowSpec: WindowSpec = { upper, consistency: 'snapshot' }
export const key = { kind: 'ticket', externalId: '001' }
export const baseline: Capabilities = {
  delta: false,
  inventory: false,
  explicitDeletes: false,
  historicalRead: false,
  events: false,
  verify: false,
  acl: 'approved_domain',
}
export const all: Capabilities = {
  delta: true,
  inventory: true,
  explicitDeletes: true,
  historicalRead: true,
  events: true,
  verify: true,
  acl: 'approved_domain',
}
export function target(patch: Partial<Target> = {}): Target {
  return {
    tenantId: 't',
    connectionId: 'cn',
    configVersion: '1',
    accessDomainId: 'd',
    deadlineMs: now + 1000,
    maxBytes: 20_000,
    maxRows: 10,
    signal: new AbortController().signal,
    sourceId: 'src',
    epoch: '1',
    partition: 'incident',
    fields: ['title'],
    filterVersion: '1',
    scopeDigest: 'scope',
    ...patch,
  }
}
export function row(id = '001'): Extract<Row, { op: 'upsert' }> {
  return {
    op: 'upsert',
    key: { kind: key.kind, externalId: id },
    proof: { nativeVersion: 'v1', observedAt: upper, locator: 'incident/' + id },
    access: { policyRef: 'policy', version: 'acl1', validUntil: '2026-01-02T00:00:00Z' },
    fields: { title: 'example' },
  }
}
export function end(rows: readonly Row[]): Extract<Page, { state: 'complete' }> {
  return {
    rows,
    state: 'complete',
    scopeDigest: 'scope',
    completionProof: 'terminal',
    checkpoint: { cursor: 'next', coveredThrough: upper },
  }
}
export function provider(patch: Partial<PullConnector> = {}): PullConnector {
  return {
    provider: 'fake',
    contractVersion: '1',
    capabilities: baseline,
    async probe() {
      return { containerId: 'container', scopeDigest: 'scope' }
    },
    async *discover() {
      yield { partition: 'incident', fields: ['title'], status: 'available' }
    },
    async begin() {
      return windowSpec
    },
    async scan() {
      return end([row()])
    },
    async authorize(_t, _actor, keys) {
      return keys.map((k) => ({ key: k, decision: 'allow', fields: ['title'], access: row().access }))
    },
    async read(_t, keys) {
      return keys.map((k) => row(k.externalId))
    },
    async decodeEvent() {
      return { eventId: 'e', partition: 'incident', externalId: '001', action: 'acl' }
    },
    ...patch,
  }
}
export function core(patch: Partial<Core> = {}): Core {
  const clock = patch.clock ?? fakeClock()
  return {
    clock,
    current: () => ({ instance: all, partition: all, tenant: all }),
    verifyCompletion: (_t, _s, page) => page.completionProof === 'terminal',
    validateRows: (rows, t) =>
      checkedRows(rows, t, {
        kind: 'ticket',
        partition: 'incident',
        fields: { title: { type: 'text', required: true } },
        now: clock.now(),
        verifyAccess: (r) => r.access.policyRef === 'policy',
        verifyDelete: (r) =>
          r.deletionProof === 'independent-delete' &&
          t.epoch === '1' &&
          r.proof.nativeVersion === 'v1' &&
          r.key.externalId === '001',
      }),
    allowedFields: () => ['title'],
    ...patch,
  }
}
export function sdkFor(adapter: PullConnector, t = target(), guards = core()) {
  return createSdk(new ConnectorRegistry().register(adapter, pins), t, guards)
}
