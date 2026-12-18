// Opt-in offline harness. The registered adapter performs no network or vault I/O.
import { createHmac } from 'node:crypto'
import { ConnectorRegistry } from '../connectors/registry.ts'
import { check } from '../connections/manage.ts'
import { origins } from '../http/connections.ts'
import type { Dispatch } from './dispatch.ts'
import type { PullConnector } from '../sources/contract.ts'

export function simulation(raw: string): Dispatch {
  const { actor, refs, signingKey } = JSON.parse(raw)
  check(
    actor?.actorId &&
      actor?.tenantId &&
      typeof signingKey === 'string' &&
      signingKey.length >= 32 &&
      typeof refs === 'object' &&
      refs,
  )
  const allowed = origins()
  const capabilities = {
    acl: 'approved_domain',
    delta: true,
    inventory: true,
    explicitDeletes: false,
    historicalRead: false,
    verify: false,
    events: true,
  } as const
  return {
    actor,
    eventKey: (connection) => createHmac('sha256', signingKey).update(connection).digest(),
    environment: {
      origins: allowed,
      clock: {
        now: Date.now,
        schedule(fn, delay) {
          const timer = setTimeout(fn, delay)
          return () => clearTimeout(timer)
        },
      },
      catalog: [{ partition: 'demo', kind: 'fixture', fields: ['title'], filters: [] }],
      async open(binding) {
        check(
          binding.tenant === actor.tenantId &&
            Object.hasOwn(refs, binding.origin) &&
            refs[binding.origin] === binding.ref &&
            binding.redirect === 'error',
        )
        const adapter: PullConnector = {
          provider: 'servicenow',
          contractVersion: '1',
          capabilities,
          async probe() {
            return { containerId: allowed.get(binding.origin)!, scopeDigest: 'fixture-v1' }
          },
          async *discover() {
            yield { partition: 'demo', fields: ['title'], status: 'available', estimatedRows: 1 }
          },
          async begin(_t, _mode, from) {
            return {
              upper: new Date().toISOString(),
              consistency: 'snapshot',
              ...(from ? { lower: new Date(Date.parse(from.coveredThrough) - 1000).toISOString() } : {}),
            }
          },
          async scan(t, s) {
            return {
              state: 'complete',
              scopeDigest: t.scopeDigest,
              checkpoint: { cursor: s.window.upper, coveredThrough: s.window.upper },
              completionProof: 'fixture',
              rows: [
                {
                  op: 'upsert',
                  key: { kind: 'fixture', externalId: 'one' },
                  proof: {
                    nativeVersion: 'v1',
                    observedAt: '2020-01-01T00:00:00Z',
                    locator: 'demo/one#title',
                  },
                  fields: { title: 'Offline fixture' },
                  access: { policyRef: 'fixture', version: '1', validUntil: '2099-01-01T00:00:00Z' },
                },
              ],
            }
          },
          async authorize() {
            return []
          },
          async decodeEvent() {
            throw Error('use signed inbox')
          },
        }
        return new ConnectorRegistry().register(adapter, {
          implementation: 'simulation-1',
          normalization: '1',
        })
      },
      core: {
        current: () => ({ instance: capabilities, partition: capabilities, tenant: capabilities }),
        verifyCompletion: (_t, _s, p) => p.completionProof === 'fixture',
      },
      profile: () => ({
        kind: 'fixture',
        partition: 'demo',
        now: Date.now(),
        fields: { title: { type: 'text', required: true } },
        verifyAccess: (r) => r.access.policyRef === 'fixture',
      }),
      expected: () => new Map([['one', 'v1']]),
    },
  }
}
