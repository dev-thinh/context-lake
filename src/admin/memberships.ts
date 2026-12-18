import { randomUUID } from 'node:crypto'
import { setPrincipal, type Sql } from '../db/transaction.ts'
import type { Identity } from '../auth/authenticate.ts'
import { audit } from '../telemetry/audit.ts'

export async function requireAdmin(db: Sql) {
  // Serialize changes before rechecking the current administrator.
  const t = await db.query<{ tenant_id: string }>('select tenant_id from lake.tenants for update')
  const a = await db.query(
    "select from lake.principals where principal_id=current_setting('lake.actor_id')::uuid and administrator and not locked",
  )
  if (!a.rows.length || t.rows.length !== 1) throw Error('forbidden')
  return t.rows[0].tenant_id
}
export async function bump(db: Sql) {
  await db.query('update lake.tenants set authz_version=authz_version+1')
}
export async function workspace(db: Sql, name: string) {
  const tenant = await requireAdmin(db)
  const id = randomUUID()
  if (!name) throw Error('missing_name')
  await db.query('insert into lake.workspaces values($1,$2,$3)', [tenant, id, name])
  await audit(db, id, 'workspace')
  return id
}
export async function invite(db: Sql, workspace: string, principal: string, role: string, expires: string) {
  const tenant = await requireAdmin(db)
  const id = randomUUID()
  const inserted = await db.query(
    `insert into lake.invitations select $1,$2,$3,issuer,subject,$5,$6 from lake.principals
    where principal_id=$4 and not locked and kind='user' and $5::timestamptz>clock_timestamp() returning invitation_id`,
    [tenant, id, workspace, principal, expires, role],
  )
  if (!inserted.rows.length) throw Error('invalid_invitation')
  await audit(db, id, 'invite')
  return id
}
export async function accept(db: Sql, tenantId: string, id: string, user: Identity) {
  await setPrincipal(db, { tenantId, actorId: randomUUID() })
  if (user.expires <= Date.now() / 1000) throw Error('expired')
  const {
    rows: [inv],
  } = await db.query(
    `delete from lake.invitations where invitation_id=$1 and issuer=$2 and subject=$3
    and expires_at>clock_timestamp() returning workspace_id,role_name`,
    [id, user.issuer, user.subject],
  )
  if (!inv) throw Error('forbidden')

  const {
    rows: [p],
  } = await db.query<{ principal_id: string }>(
    "select principal_id from lake.principals where issuer=$1 and subject=$2 and not locked and kind='user'",
    [user.issuer, user.subject],
  )
  if (!p) throw Error('forbidden')
  await setPrincipal(db, { tenantId, actorId: p.principal_id })
  await db.query('insert into lake.memberships values($1,$2,$3,$4)', [
    tenantId,
    inv.workspace_id,
    p.principal_id,
    inv.role_name,
  ])
  await bump(db)
  await audit(db, id, 'accept')
  return p.principal_id
}
export async function administrator(db: Sql, id: string, enabled: boolean) {
  await requireAdmin(db)
  const result = await db.query(
    `update lake.principals set administrator=$2 where principal_id=$1
    and kind='user' and not locked and ($2 or exists(select from lake.principals where administrator and principal_id<>$1))
    returning principal_id`,
    [id, enabled],
  )
  if (!result.rows.length) throw Error('invalid_handover')
  await bump(db)
  await audit(db, id, 'admin')
}
export async function membership(db: Sql, workspace: string, id: string, role: 'member' | 'manager' | null) {
  await requireAdmin(db)
  const args = [workspace, id]
  const where = 'where workspace_id=$1 and principal_id=$2'
  if (role === null) {
    for (const table of ['actions', 'source_grants', 'memberships'])
      await db.query('delete from lake.' + table + ' ' + where, args)
  } else {
    if (!['member', 'manager'].includes(role)) throw Error('invalid_role')
    const result = await db.query(
      'update lake.memberships set role_name=$3 ' + where + ' returning principal_id',
      [...args, role],
    )
    if (!result.rows.length) throw Error('missing_member')
  }
  await bump(db)
  await audit(db, id, 'membership')
}
