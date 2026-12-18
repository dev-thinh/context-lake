import { externalize } from '../storage/policy.js'
import { createHash } from 'node:crypto'
import type { Fault, Page, Row, Target } from '../sources/contract.js'
import { evidenceFor } from './evidence.js'
import { validateRow, type Profile } from './validate.js'

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')
}
function normalize(row: Row, p: Profile) {
  const evidence = evidenceFor(row, p)
  const objectFields: string[] = []
  const fields: Record<string, unknown> = {}
  const aliases: Record<string, string> = {}
  const links: Record<string, unknown> = {}
  const input: Record<string, unknown> = {}
  if (row.op === 'upsert') {
    for (const name of Object.keys(row.fields).sort()) {
      const spec = p.fields[name]
      const raw = row.fields[name]
      const value =
        spec.type === 'text' && typeof raw === 'string' ? raw.normalize('NFC').replace(/\r\n?/g, '\n') : raw
      fields[name] = value
      if (externalize(spec, value)) objectFields.push(name)
      if (spec.alias && typeof value === 'string' && value.trim()) aliases[name] = value
      if (spec.link) links[name] = value
      if (spec.semantic) input[name] = value
    }
  }
  const acl = row.op === 'upsert' ? [row.access.policyRef, row.access.version, row.access.validUntil] : null
  const content = row.op === 'upsert' ? row.contentRef : null
  const hashes = {
    record: digest(['v1', row.op, fields, content]),
    metadata: digest(aliases),
    links: digest(links),
    input: digest(['v1', input]),
    acl: digest(acl),
  }
  const data = row.op === 'upsert' ? { ...row, fields } : row
  return { ...data, evidence, hashes, aliases, objectFields }
}
type Binding = Pick<
  Target,
  'tenantId' | 'sourceId' | 'epoch' | 'connectionId' | 'configVersion' | 'accessDomainId'
> & { readonly complete: boolean }
export type Change = ReturnType<typeof normalize> & { binding?: Binding }

export function normalizeBatch(rows: readonly unknown[], profile: Profile) {
  const kept = new Map<string, { change: Change; fingerprint: string; index: number }>()
  const conflicts = new Set<string>()
  const faults: Fault[] = []
  function reject(index: number, code: Fault['code'] = 'invalid_data') {
    faults.push({ code, correlationId: 'row-' + index })
  }
  if (!Array.isArray(rows)) throw new Error('invalid_batch')
  rows.forEach((input, index) => {
    try {
      const row: unknown = structuredClone(input)
      if (!validateRow(row, profile)) return reject(index)
      const change = normalize(row, profile)
      const key = JSON.stringify([row.key.kind, row.key.externalId])
      const fingerprint = digest([
        change.hashes,
        change.op === 'unavailable'
          ? change.reason
          : [
              change.proof.nativeVersion,
              change.proof.locator,
              change.op === 'delete' ? change.deletionProof : null,
            ],
      ])
      const previous = kept.get(key)
      if (conflicts.has(key)) return reject(index)
      if (previous) {
        if (previous.fingerprint === fingerprint) return
        kept.delete(key)
        conflicts.add(key)
        reject(previous.index)
        return reject(index)
      }
      if (change.op === 'unavailable') reject(index, 'incomplete')
      kept.set(key, { change, fingerprint, index })
    } catch {
      reject(index)
    }
  })
  const changes = Array.from(kept.values(), (v) => v.change)
  return { changes, faults, coverage: faults.length ? ('partial' as const) : ('complete' as const) }
}

// Core hook for SDK pages. Keep normalized metadata internal to the lake.
export function checkedRows(rows: readonly unknown[], target: Target, p: Profile): Row[] {
  if (p.partition !== target.partition) throw new Error('scope_changed')
  const batch = normalizeBatch(rows, p)
  if (batch.faults.some((f) => f.code !== 'incomplete')) throw new Error('invalid_data')
  return batch.changes.map(({ evidence, hashes, aliases, objectFields, ...row }) => {
    if (row.op === 'upsert' && !Object.keys(row.fields).every((k) => target.fields.includes(k)))
      throw new Error('scope_changed')
    return row
  })
}

// Aggregate one ordered SDK scan, after scope and completion proofs were checked.
// A candidate checkpoint is never persisted here.
export function normalizePages(
  pages: readonly Page[],
  target: Target,
  p: Profile,
  verified?: (pages: readonly Page[], target: Target) => boolean,
) {
  const faults: Fault[] = []
  const rows: Row[] = []
  const seen = new Set<string>()
  for (const [index, page] of pages.entries()) {
    const correlationId = 'page-' + index
    if (page.scopeDigest !== target.scopeDigest || p.partition !== target.partition) {
      faults.push({ code: 'scope_changed', correlationId })
      break
    }
    if (page.state === 'more') {
      if (seen.has(page.nextPage)) {
        faults.push({ code: 'bad_cursor', correlationId })
        break
      }
      seen.add(page.nextPage)
    } else if (index !== pages.length - 1) {
      faults.push({ code: 'incomplete', correlationId })
      break
    }
    if (page.state === 'partial') faults.push(...page.faults)
    if (rows.length + page.rows.length > target.maxRows) {
      faults.push({ code: 'budget', correlationId })
      break
    }
    for (const row of page.rows) {
      if (row.op === 'upsert' && Object.keys(row.fields).some((k) => !target.fields.includes(k)))
        faults.push({ code: 'scope_changed', correlationId })
      else rows.push(row)
    }
  }
  const batch = normalizeBatch(rows, p)
  faults.push(...batch.faults)
  const last = pages.at(-1)
  if (!faults.length && (last?.state !== 'complete' || verified?.(pages, target) !== true))
    faults.push({ code: 'incomplete', correlationId: 'scan' })
  const checkpoint = !faults.length && last?.state === 'complete' ? last.checkpoint : undefined
  const { tenantId, sourceId, epoch, connectionId, configVersion, accessDomainId } = target
  const binding = Object.freeze({
    tenantId,
    sourceId,
    epoch,
    connectionId,
    configVersion,
    accessDomainId,
    complete: !!checkpoint,
  })
  const changes = batch.changes.map((change) => ({ ...change, binding }))
  return { changes, faults, coverage: checkpoint ? ('complete' as const) : ('partial' as const), checkpoint }
}
