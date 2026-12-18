import type { Row } from '../sources/contract.js'
import type { Profile } from './validate.js'

export function evidenceFor(row: Row, profile: Profile) {
  if (row.op === 'unavailable') return null
  const { externalId } = row.key
  const { partition } = profile
  const [base, fragment, ...rest] = row.proof.locator.split('#')
  const prefix = partition + '/'
  const expected = externalId.startsWith(prefix) ? externalId : prefix + externalId
  if (base !== expected || rest.length || /[\\%?]|(?:^|\/)\.{0,2}(?:\/|$)/.test(base))
    throw new Error('invalid_locator')
  const evidence = { ...row.proof, externalId, partition }
  if (fragment === undefined) return evidence
  if (profile.file) {
    const match = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(fragment)
    if (!match) throw new Error('invalid_range')
    const first = Number(match[1]),
      last = Number(match[2] ?? match[1])
    if (first > last || !Number.isSafeInteger(last)) throw new Error('invalid_range')
    return { ...evidence, lines: [first, last] }
  }
  if (row.op !== 'upsert' || !Object.hasOwn(row.fields, fragment)) throw new Error('invalid_field')
  return { ...evidence, field: fragment }
}
