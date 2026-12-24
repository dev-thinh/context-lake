import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Snapshot } from './resolve.ts'

// Signing keys are unique to an actor's snapshot and expire with it. A cursor
// can be replayed across transports with any JSON object property order.
export function pagination(snapshot: Snapshot, path: string, body: Record<string, unknown>) {
  const { cursor, ...params } = body
  const canonical = JSON.stringify([path, params, snapshot.ranking], (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  )
  const sign = (after: string) =>
    after +
    '.' +
    createHmac('sha256', snapshot.signing_key).update(canonical).update(after).digest('base64url')
  if (cursor === undefined) return { sign, after: undefined }
  if (typeof cursor !== 'string') throw Error('INVALID_REQUEST')
  const after = cursor.split('.')[0]
  const expected = Buffer.from(sign(after))
  if (
    !after ||
    Buffer.byteLength(cursor) !== expected.length ||
    !timingSafeEqual(Buffer.from(cursor), expected)
  )
    throw Error('INVALID_REQUEST')
  return { sign, after }
}
