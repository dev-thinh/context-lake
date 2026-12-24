import type { Sql } from '../db/transaction.ts'
import { digest } from '../resources/normalize.ts'
export type Reply = { data: unknown; etag?: string }
export async function once(
  db: Sql,
  route: string,
  key: string,
  body: object,
  run: () => Promise<Reply>,
  reopen?: (id: string) => Promise<Reply>,
): Promise<Reply> {
  if (!key?.trim() || key.length > 160) throw Error('INVALID_REQUEST')
  const stamp = digest(body)
  await db.query(
    "select pg_advisory_xact_lock(hashtextextended(current_setting('lake.tenant_id')||current_setting('lake.actor_id')||$1||$2,62))",
    [route, key],
  )
  const old = (
    await db.query<{ fingerprint: string; response: Reply & { ref?: string }; valid: boolean }>(
      `select fingerprint,response,t.authz_version=r.authz_version valid from lake.receipts r join lake.tenants t using(tenant_id) where route=$1 and request_key=$2`,
      [route, key],
    )
  ).rows[0]
  if (old) {
    if (old.fingerprint !== stamp) throw Error('IDEMPOTENCY_CONFLICT')
    if (reopen && old.response.ref) return reopen(old.response.ref)
    if (!old.valid) throw Error('FORBIDDEN')
    return old.response
  }
  const reply = await run()
  const data = reply.data as Record<string, string> | undefined
  const receipt = reopen && data ? { ref: data.annotation_id ?? data.view_id ?? data.collection_id } : reply
  await db.query(
    `insert into lake.receipts(tenant_id,owner_id,route,request_key,fingerprint,authz_version,response)
 select tenant_id,current_setting('lake.actor_id')::uuid,$1,$2,$3,authz_version,$4 from lake.tenants`,
    [route, key, stamp, JSON.stringify(receipt)],
  )
  return reply
}
