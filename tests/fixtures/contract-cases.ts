import type { Capabilities, Page, PullConnector, Row } from '../../src/sources/contract.js'
import type { ContractCases, ContractFixture } from '../../src/connectors/conformance.js'
import { fakeClock } from './fake-clock.js'
import { baseline, core, end, key, provider, row, sdkFor, target, upper, windowSpec } from './provider.js'

export function contractCases(
  capabilities: Capabilities = baseline,
  fault?: 'scope' | 'early' | 'latest',
): ContractCases {
  return (scenario) => {
    const calls: ContractFixture['calls'] = []
    const clock = fakeClock()
    const controller = new AbortController()
    const keys: ContractFixture['keys'] = [key, row('002').key]
    const first = row()
    const second = row('002')
    const deletion: Row = { op: 'delete', key, proof: first.proof, deletionProof: 'independent-delete' }
    const source = [first, second]
    let snapshot: typeof source = []
    let scans = 0
    const paginated = ['short', 'loop', 'delta'].includes(scenario)
    const adapter: PullConnector = provider({
      capabilities,
      async probe() {
        calls.push('probe')
        return { containerId: 'container', scopeDigest: 'scope' }
      },
      async *discover() {
        calls.push('discover')
        if (scenario === 'timeout' || scenario === 'abort') await new Promise<void>(() => {})
        yield { partition: 'incident', fields: ['title'], status: 'available' }
      },
      async begin() {
        calls.push('begin')
        if (scenario === 'expiredCursor') throw { code: 'bad_cursor', message: 'raw-cursor' }
        snapshot = structuredClone(source)
        return windowSpec
      },
      async scan(t, scan): Promise<Page> {
        calls.push('scan')
        scans++
        if (scenario === '403' || scenario === '429') {
          throw { status: Number(scenario), retryAfterMs: 250, body: 'raw-secret' }
        }
        if (scenario === 'scope' || fault === 'scope') return { ...end([]), scopeDigest: 'changed' }
        if (scenario === 'empty') return end([])
        if (scenario === 'duplicate') return end([first, first])
        if (scenario === 'partial')
          return {
            state: 'partial',
            rows: [],
            scopeDigest: t.scopeDigest,
            faults: [{ code: 'transient', correlationId: 'corr' }],
          }
        if (scenario === 'explicitDeletes' || scenario === 'unprovenDelete') {
          return end([
            { ...deletion, deletionProof: scenario === 'unprovenDelete' ? 'forged' : deletion.deletionProof },
          ])
        }
        if (scenario === 'inventory') return end(snapshot)
        if (scenario === 'aclChange')
          return end([{ ...first, access: { ...first.access, version: 'v' + scans } }])
        if (paginated && (!scan.page || scenario === 'loop')) {
          if (fault === 'early') return end([first])
          if (scenario === 'delta') source.push(row('003')) // beyond the pinned window
          return { rows: [snapshot[0]], scopeDigest: t.scopeDigest, state: 'more', nextPage: 'raw-cursor' }
        }
        return end(snapshot.slice(1))
      },
      async authorize(_t, _actor, requested) {
        calls.push('authorize')
        if (scenario === 'missing') return []
        const access = scenario === 'expired' ? { ...first.access, validUntil: upper } : first.access
        return requested.map((k) => ({ key: k, decision: 'allow', fields: ['title'], access }))
      },
      async read(_t, requested, _actor, native) {
        calls.push('read')
        const version = scenario === 'wrongVersion' || fault === 'latest' ? 'latest' : (native ?? 'v1')
        return requested.map((k) => {
          const r = row(k.externalId)
          r.proof.nativeVersion = version
          return r
        })
      },
      async decodeEvent() {
        calls.push('decodeEvent')
        return { eventId: 'event', action: 'acl', partition: 'incident', externalId: '001' }
      },
    })
    const sdk = sdkFor(
      adapter,
      target({ signal: controller.signal }),
      core({
        clock,
        verifyCompletion: (_t, request, page, cursors) =>
          page.completionProof === 'terminal' &&
          (!paginated ||
            (request.page === 'raw-cursor' && cursors.length === 1 && cursors[0] === request.page)),
      }),
    )
    return {
      sdk,
      calls,
      keys,
      actor: 'actor-private',
      nativeRef: 'historical',
      event: new Uint8Array([1]),
      from: { cursor: 'previous', coveredThrough: '2025-12-31T00:00:00Z' },
      abort: () => controller.abort(),
      expire: () => clock.advance(1001),
    }
  }
}
