import type { Sql } from '../db/transaction.ts'
import { randomUUID } from 'node:crypto'
export function denial() {
  return { trace_id: randomUUID(), reason: 'forbidden', outcome: 'denied' } as const
}
export async function audit(
  db: Sql,
  target: string,
  operation:
    | 'bootstrap'
    | 'workspace'
    | 'invite'
    | 'accept'
    | 'membership'
    | 'admin'
    | 'grant'
    | 'revoke'
    | 'register'
    | 'bind'
    | 'probe'
    | 'discover'
    | 'rotate'
    | 'pause'
    | 'remove'
    | 'approve'
    | 'preview'
    | 'impact'
    | 'reject'
    | 'refresh'
    | 'cancel',
  allowed = true,
) {
  await db.query(
    `insert into lake.audit(tenant_id,actor_id,target_id,operation,outcome,reason)
    values(current_setting('lake.tenant_id')::uuid,current_setting('lake.actor_id')::uuid,$1,$2,$3,$4)`,
    [target, operation, allowed ? 'ok' : 'denied', allowed ? 'allowed' : 'forbidden'],
  )
}
