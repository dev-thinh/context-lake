import type { StoragePolicy } from '../storage/policy.js'
import { Ajv2020 } from 'ajv/dist/2020.js'
import type { Row } from '../sources/contract.js'

export type Field = Readonly<
  StoragePolicy & {
    type: 'text' | 'code' | 'id' | 'timestamp' | 'boolean' | 'number'
    required?: boolean
    alias?: boolean
    link?: boolean
    semantic?: boolean
  }
>
export type Profile = Readonly<{
  kind: string
  partition: string
  file?: boolean
  now: number
  fields: Readonly<Record<string, Field>>
  verifyAccess: (row: Extract<Row, { op: 'upsert' }>) => boolean
  verifyDelete?: (row: Extract<Row, { op: 'delete' }>) => boolean
  verifyContent?: (row: Extract<Row, { op: 'upsert' }>) => boolean
}>

const id = { type: 'string', minLength: 1, maxLength: 1024, pattern: '^[^\\x00-\\x1f]+$' }
function closed(properties: Record<string, unknown>, required = Object.keys(properties)) {
  return { type: 'object', additionalProperties: false, properties, required }
}
const key = closed({ kind: id, externalId: id })
const proof = closed({ nativeVersion: id, observedAt: id, locator: id })
const access = closed({ policyRef: id, version: id, validUntil: id })
const check = new Ajv2020({ strict: true, ownProperties: true }).compile<Row>({
  oneOf: [
    closed({ op: { const: 'upsert' }, key, proof, access, fields: { type: 'object' }, contentRef: id }, [
      'op',
      'key',
      'proof',
      'access',
      'fields',
    ]),
    closed({ op: { const: 'delete' }, key, proof, deletionProof: id }),
    closed({ op: { const: 'unavailable' }, key, reason: { enum: ['acl', 'missing', 'unknown'] } }),
  ],
})

export function instant(value: string) {
  if (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?Z$/.test(value)) return NaN
  const ms = Date.parse(value)
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19) ? ms : NaN
}

function validField(field: Field, value: unknown) {
  if (value === null) return !field.required
  switch (field.type) {
    case 'boolean':
      return typeof value === 'boolean'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'timestamp':
      return typeof value === 'string' && Number.isFinite(instant(value))
    case 'id':
      return typeof value === 'string' && !!value.trim() && !value.includes('\0')
    case 'text':
    case 'code':
      return typeof value === 'string' && !value.includes('\0')
  }
}

export function validateRow(input: unknown, p: Profile): input is Row {
  if (!check(input) || input.key.kind !== p.kind || !input.key.externalId.trim() || !Number.isFinite(p.now))
    return false
  if (input.op === 'unavailable') return true
  const observed = instant(input.proof.observedAt)
  if (!(observed <= p.now)) return false
  if (input.op === 'delete') return p.verifyDelete?.(input) === true
  const expiry = instant(input.access.validUntil)
  if (
    !(expiry > p.now) ||
    p.verifyAccess(input) !== true ||
    (input.contentRef !== undefined && p.verifyContent?.(input) !== true)
  )
    return false
  if (!Object.entries(p.fields).every(([k, f]) => !f.required || Object.hasOwn(input.fields, k))) return false
  return Object.entries(input.fields).every(
    ([k, v]) =>
      Object.hasOwn(p.fields, k) &&
      p.fields[k].storage !== 'exclude' &&
      !/^(?:tenant(_?id)?|owner(_?id)?|actor(_?id)?|grants?|acl|roles?|__proto__|constructor|prototype)$/i.test(
        k,
      ) &&
      validField(p.fields[k], v),
  )
}
