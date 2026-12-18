import { randomUUID } from 'node:crypto'
import type { Access, Checkpoint, Fault, Key, Page, Part, WindowSpec } from '../sources/contract.js'

type Failure = Fault['code'] | 'unsupported' | 'cancelled'
export class ConnectorError extends Error {
  readonly code: Failure
  readonly correlationId = randomUUID()
  readonly retryAfterMs?: number
  constructor(code: Failure, retryAfterMs?: number) {
    super(code)
    this.code = code
    this.retryAfterMs = retryAfterMs
  }
}

export function ensure(ok: unknown, code: Failure = 'invalid_data'): asserts ok {
  if (!ok) throw new ConnectorError(code)
}

export function object(value: unknown, required: string[], optional: string[] = []) {
  ensure(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      required.every((k) => Object.hasOwn(value, k)) &&
      Object.keys(value).every((k) => required.includes(k) || optional.includes(k)),
  )
}

export function id(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function names(values: readonly string[]) {
  ensure(Array.isArray(values) && values.every(id) && new Set(values).size === values.length)
}

export function instant(value: string): number {
  ensure(id(value) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value))
  const parsed = Date.parse(value)
  ensure(Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === value.slice(0, 19))
  return parsed
}

export function keyId(key: Key) {
  object(key, ['kind', 'externalId'])
  ensure(id(key.kind) && id(key.externalId))
  return JSON.stringify([key.kind, key.externalId])
}

export function checkAccess(access: Access, now: number) {
  object(access, ['policyRef', 'version', 'validUntil'])
  ensure(id(access.policyRef) && id(access.version))
  ensure(instant(access.validUntil) > now, 'forbidden')
}

export function checkPart(part: Part) {
  object(part, ['partition', 'fields', 'status'], ['estimatedRows'])
  names(part.fields)
  ensure(id(part.partition) && ['available', 'blocked', 'unsupported', 'unknown'].includes(part.status))
  if ('estimatedRows' in part) ensure(Number.isSafeInteger(part.estimatedRows) && part.estimatedRows! >= 0)
}

export function checkCheckpoint(value: Checkpoint) {
  object(value, ['cursor', 'coveredThrough'])
  ensure(id(value.cursor), 'bad_cursor')
  return instant(value.coveredThrough)
}

export function checkWindow(window: WindowSpec, from?: Checkpoint) {
  object(window, ['upper', 'consistency'], ['lower'])
  ensure(['snapshot', 'bounded'].includes(window.consistency))
  const upper = instant(window.upper)
  if ('lower' in window) ensure(instant(window.lower!) < upper)
  if (from) {
    const previous = checkCheckpoint(from)
    ensure(previous < upper && (!window.lower || instant(window.lower) <= previous), 'bad_cursor')
  }
}

const codes: Fault['code'][] = [
  'auth',
  'forbidden',
  'throttled',
  'transient',
  'bad_cursor',
  'invalid_data',
  'scope_changed',
  'incomplete',
  'budget',
]

function delay(ms: unknown): ms is number {
  return typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0
}

export function checkPage(page: Page, scope: string) {
  const common = ['state', 'scopeDigest', 'rows']
  ensure(page && Array.isArray(page.rows))
  ensure(page.scopeDigest === scope, 'scope_changed')
  if (page.state === 'more') {
    object(page, [...common, 'nextPage'])
    ensure(id(page.nextPage), 'bad_cursor')
  } else if (page.state === 'complete') {
    object(page, [...common, 'completionProof', 'checkpoint'])
    ensure(id(page.completionProof), 'incomplete')
    checkCheckpoint(page.checkpoint)
  } else {
    ensure(page.state === 'partial')
    object(page, [...common, 'faults'], ['resumePage'])
    if ('resumePage' in page) ensure(id(page.resumePage))
    ensure(Array.isArray(page.faults) && page.faults.length > 0)
    for (const fault of page.faults) {
      object(fault, ['code', 'correlationId'], ['retryAfterMs'])
      ensure(codes.includes(fault.code) && id(fault.correlationId))
      if ('retryAfterMs' in fault) ensure(delay(fault.retryAfterMs))
    }
  }
}

// Only recognized categories and delays cross the adapter boundary.
export function sourceError(error: unknown) {
  const e = error as Partial<Fault> & { status?: number }
  const code =
    e?.status === 401
      ? 'auth'
      : e?.status === 403
        ? 'forbidden'
        : e?.status === 429
          ? 'throttled'
          : e?.code && codes.includes(e.code)
            ? e.code
            : 'transient'
  return new ConnectorError(code, delay(e?.retryAfterMs) ? e.retryAfterMs : undefined)
}
