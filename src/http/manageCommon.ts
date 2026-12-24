import { createHmac, randomBytes } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import type { Sql, Principal } from '../db/transaction.ts'

export type Actor = Principal & { admin: boolean }
export type Row = Record<string, unknown>
export function ensure(ok: unknown, code = 'invalid_input'): asserts ok {
  if (!ok) throw Error(code)
}
export function uuid(value: unknown) {
  ensure(typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value))
  return value
}
export function one<T>(rows: T[]) {
  ensure(rows.length, 'not_found')
  return rows[0]
}
export function clean(row: Row) {
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v != null))
}
const key = randomBytes(32)
export function context(
  db: Sql,
  actor: Actor,
  method: string,
  path: string,
  body: Row,
  headers: IncomingHttpHeaders,
) {
  const { pathname, searchParams: q } = new URL(path, 'https://management.invalid')
  const [, group, id, action, target] = pathname.split('/')
  function page<T>(rows: T[]) {
    const limit = Number(q.get('limit') ?? 20)
    ensure(Number.isInteger(limit) && limit >= 1 && limit <= 100)
    const cursor = q.get('cursor')
    q.delete('cursor')
    const snapshot = createHmac('sha256', key)
      .update(JSON.stringify([actor, pathname, q.toString(), rows]))
      .digest()
    const sign = (offset: number, until: number) =>
      [
        offset,
        until,
        createHmac('sha256', snapshot)
          .update(offset + '/' + until)
          .digest('base64url'),
      ].join('.')
    const [start, expires] = cursor?.split('.').map(Number) ?? [0, Date.now() + 900000]
    if (cursor !== null) ensure(expires > Date.now() && cursor === sign(start, expires))
    return {
      items: rows.slice(start, start + limit),
      next_cursor: start + limit < rows.length ? sign(start + limit, expires) : null,
    }
  }
  function match(etag: unknown) {
    const tag = headers['if-match']
    ensure(tag && (tag === String(etag) || tag === '"' + etag + '"'), 'stale')
  }
  return { db, actor, method, group, id, action, target, q, body, page, match }
}
export type Context = ReturnType<typeof context>
export const liveMember = `m.principal_id=current_setting('lake.actor_id')::uuid and
 (m.expires_at is null or m.expires_at>clock_timestamp())`
export const liveAction = `${liveMember} and (g.expires_at is null or g.expires_at>clock_timestamp())`
export const canSync = `exists(select from lake.actions g join lake.memberships m using(tenant_id,workspace_id,principal_id)
 where g.source_id=s.source_id and g.action='sync' and ${liveAction})`
