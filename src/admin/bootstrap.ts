import { createHash, randomUUID } from 'node:crypto'
import { inTransaction, type Sql } from '../db/transaction.ts'
import { audit } from '../telemetry/audit.ts'
import type { Identity } from '../auth/authenticate.ts'

// Deployment-only connection. Never mounted on the HTTP server.
export async function bootstrap(
  db: Sql,
  id: Identity,
  request: { tenantId: string; name: string; issuer: string; subject: string; expires: number },
) {
  const { tenantId, name, issuer, subject, expires } = request
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([tenantId, name, issuer, subject, expires]))
    .digest('hex')
  const actorId = randomUUID()
  return inTransaction(db, { tenantId, actorId }, async (tx) => {
    await tx.query('select pg_advisory_xact_lock(hashtextextended($1::uuid::text,0))', [tenantId])
    const now = Date.now() / 1000
    if (
      !name ||
      id.issuer !== issuer ||
      id.subject !== subject ||
      id.expires <= now ||
      !Number.isSafeInteger(expires) ||
      expires <= now ||
      expires > now + 600
    )
      throw Error('invalid_bootstrap')
    const existing = await tx.query('select bootstrap_hash from lake.tenants where tenant_id=$1', [tenantId])
    if (existing.rows.length) {
      if (existing.rows[0].bootstrap_hash !== fingerprint) throw Error('already_claimed')
      return { tenantId, created: false }
    }
    await tx.query('insert into lake.tenants(tenant_id,name,bootstrap_hash) values($1,$2,$3)', [
      tenantId,
      name,
      fingerprint,
    ])
    await tx.query(
      'insert into lake.principals(tenant_id,principal_id,issuer,subject,administrator) values($1,$2,$3,$4,true)',
      [tenantId, actorId, issuer, subject],
    )
    await audit(tx, tenantId, 'bootstrap')
    return { tenantId, created: true }
  })
}
