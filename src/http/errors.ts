import { randomUUID } from 'node:crypto'
const codes: Record<string, number> = {
  INVALID_REQUEST: 400,
  SN_AUTH_FAILED: 422,
  SN_ACCESS_DENIED: 422,
  VERIFICATION_BUSY: 503,
  UNSUPPORTED_CAPABILITY: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  SNAPSHOT_INVALIDATED: 409,
  IDEMPOTENCY_CONFLICT: 409,
  FRESHNESS_UNMET: 409,
  SNAPSHOT_EXPIRED: 410,
  VERSION_CONFLICT: 412,
  INPUT_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA: 415,
  QUOTA_EXCEEDED: 429,
  RATE_LIMITED: 429,
  SOURCE_UNAVAILABLE: 503,
  AUTHZ_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
}
const aliases: Record<string, string> = {
  invalid_issuer: 'INVALID_REQUEST',
  invalid_invitation: 'INVALID_REQUEST',
  invalid_selection: 'INVALID_REQUEST',
  invalid_identity: 'UNAUTHENTICATED',
  stale: 'VERSION_CONFLICT',
  conflict: 'IDEMPOTENCY_CONFLICT',
  invalid_input: 'INVALID_REQUEST',
  bad_request: 'INVALID_REQUEST',
  invalid_scope: 'INVALID_REQUEST',
  unsupported: 'NOT_FOUND',
  too_large: 'INPUT_TOO_LARGE',
  invalid_name: 'UNSUPPORTED_MEDIA',
}
export function publicError(error: unknown) {
  const raw = error instanceof Error ? error.message : ''
  const sql = (error as { code?: string })?.code
  const key = Object.hasOwn(aliases, raw) ? aliases[raw] : raw.toUpperCase()
  const code = Object.hasOwn(codes, key)
    ? key
    : sql === '42501'
      ? 'FORBIDDEN'
      : sql === '23503'
        ? 'NOT_FOUND'
        : sql === '23505'
          ? 'IDEMPOTENCY_CONFLICT'
          : sql === '22P02' || sql === '23514'
            ? 'INVALID_REQUEST'
            : sql === '40001'
              ? 'VERSION_CONFLICT'
              : error instanceof SyntaxError
                ? 'INVALID_REQUEST'
                : 'INTERNAL_ERROR'
  const status = codes[code]
  return {
    status,
    data: {
      request_id: randomUUID(),
      error: { code, message: code, retryable: [429, 503].includes(status) || code === 'FRESHNESS_UNMET' },
    },
  }
}
