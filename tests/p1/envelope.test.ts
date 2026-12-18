import { expect, it } from 'vitest'
import { normalizeBatch } from '../../src/resources/normalize.js'
import { deletion, profile, upsert } from '../fixtures/resource-pages.js'

const row = upsert()
const batch = (...rows: unknown[]) => normalizeBatch(rows, profile)
const hashes = (fields: Record<string, unknown>) =>
  batch({ ...row, fields: { title: 'Café', ...fields } }).changes[0].hashes

it('normalizes prose deterministically, respecting code, null, and missing fields', () => {
  const other = { ...row, fields: { script: ' x\r\n', title: 'Cafe\u0301' } }
  expect(batch(row)).toEqual(batch(other))
  expect(batch(row, other).changes).toHaveLength(1)
  expect(hashes({ parent: null }).record).not.toEqual(hashes({}).record)
  expect(hashes({ script: ' x\r\n' }).record).not.toBe(hashes({ script: ' x\n' }).record)
  expect(hashes({ parent: '01' }).links).not.toBe(hashes({ parent: '1' }).links)
  expect(hashes({ parent: '01' }).input).toBe(hashes({ parent: '1' }).input)
  expect(hashes({ title: 'hello' }).input).not.toBe(hashes({}).input)
  expect(batch(row).changes[0].evidence).toMatchObject({
    partition: 'incident',
    externalId: '001',
    field: 'title',
    ...row.proof,
  })
  expect(batch({ ...row, access: { ...row.access, version: '2' } }).changes[0].hashes.record).toBe(
    batch(row).changes[0].hashes.record,
  )
})
it.each(
  [
    null,
    {},
    { ...row, tenantId: 'other' },
    { ...row, owner: 'a' },
    { ...row, grant: true },
    { ...row, key: { ...row.key, externalId: '' } },
    { ...row, fields: { title: 'x', tenant_id: 'other' } },
    { ...row, fields: { title: 'x', script: 123 } },
    { ...row, fields: { title: 'x', opened: '2025-02-29T00:00:00Z' } },
    { ...row, fields: { title: 'x', enabled: 'false' } },
    { ...row, fields: { script: 'private' } },
    { ...row, proof: { ...row.proof, observedAt: '2026-02-30T00:00:00Z' } },
    { ...row, proof: { ...row.proof, locator: 'incident/002#title' } },
    { ...row, proof: { ...row.proof, locator: 'incident/001#secret' } },
    { ...row, access: { ...row.access, validUntil: row.proof.observedAt } },
    { ...row, access: { ...row.access, policyRef: 'self' } },
    { ...row, contentRef: 'unknown' },
    { ...deletion(), deletionProof: undefined },
    { ...deletion(), deletionProof: 'fake' },
  ].map((x) => [x]),
)('quarantines bad input %# without exposing the row', (bad) => {
  const result = batch(bad, upsert('002'))
  expect(result.coverage).toBe('partial')
  expect(result.changes.map((c) => c.key.externalId)).toEqual(['002'])
  expect(result.faults).toEqual([{ code: 'invalid_data', correlationId: 'row-0' }])
})
it('rejects both sides of a conflict, retaining unavailability separately from deletion', () => {
  expect(batch(row, upsert('001', 'different'), row).changes).toEqual([])
  expect(batch(row, deletion()).coverage).toBe('partial')
  const denied = { op: 'unavailable', key: row.key, reason: 'acl' }
  expect(batch(denied)).toMatchObject({ coverage: 'partial', changes: [denied] })
  expect(batch(deletion())).toMatchObject({ coverage: 'complete', changes: [deletion()] })
})
it('binds file evidence to an authorized file identifier and bounded line range', () => {
  const file = { ...row, proof: { ...row.proof, locator: 'document/001#L5-L7' } }
  const p = { ...profile, partition: 'document', file: true }
  expect(normalizeBatch([file], p).changes[0].evidence).toMatchObject({ lines: [5, 7] })
  expect(
    normalizeBatch([{ ...file, proof: { ...file.proof, locator: 'document/001#L9-L1' } }], p).coverage,
  ).toBe('partial')
})
