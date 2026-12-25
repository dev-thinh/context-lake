import { setPrincipal, type Sql } from '../db/transaction.ts'
import type { Identity } from './authenticate.ts'
import { randomUUID } from 'node:crypto'

export async function resolve(db: Sql, identity: Identity, tenantId: string, workspace?: string) {
  if (!tenantId || identity.expires <= Date.now() / 1000) throw Error('forbidden')
  await setPrincipal(db, { tenantId, actorId: randomUUID() })
  const {
    rows: [row],
  } = await db.query<{ principal_id: string; administrator: boolean; kind: string }>(
    `
    select principal_id,administrator,kind from lake.principals p
    where issuer=$1 and subject=$2 and not locked and
      (((administrator or current_setting('lake.shared_read',true)='on') and $3::uuid is null) or exists
       (select from lake.memberships m where m.principal_id=p.principal_id
         and ($3::uuid is null or workspace_id=$3) and (expires_at is null or expires_at>clock_timestamp())))`,
    [identity.issuer, identity.subject, workspace ?? null],
  )
  if (!row) throw Error('forbidden')
  const actor = Object.freeze({
    tenantId,
    actorId: row.principal_id,
    admin: row.administrator,
    kind: row.kind,
  })
  await setPrincipal(db, actor)
  return actor
}
