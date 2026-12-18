import type { Profile } from '../../src/resources/validate.js'
import type { Row } from '../../src/sources/contract.js'

export const observedAt = '2026-01-01T00:00:00Z'
export const profile: Profile = {
  partition: 'incident',
  kind: 'ticket',
  now: Date.parse(observedAt),
  fields: {
    title: { type: 'text', alias: true, semantic: true, required: true },
    script: { type: 'code' },
    parent: { type: 'id', link: true },
    opened: { type: 'timestamp' },
    enabled: { type: 'boolean' },
  },
  verifyAccess: (r) => r.access.policyRef === 'verified',
  verifyDelete: (r) => r.deletionProof === 'confirmed' && r.proof.nativeVersion === 'gone',
}
export function upsert(id = '001', title = 'Café'): Extract<Row, { op: 'upsert' }> {
  return {
    op: 'upsert',
    key: { kind: 'ticket', externalId: id },
    fields: { title, script: ' x\r\n' },
    access: { policyRef: 'verified', version: '1', validUntil: '2099-01-01T00:00:00Z' },
    proof: { nativeVersion: 'v1', locator: 'incident/' + id + '#title', observedAt },
  }
}
export function deletion(id = '001'): Extract<Row, { op: 'delete' }> {
  return {
    op: 'delete',
    key: upsert(id).key,
    proof: { nativeVersion: 'gone', locator: 'incident/' + id, observedAt },
    deletionProof: 'confirmed',
  }
}
