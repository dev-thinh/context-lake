import { operations } from './connections.ts'
import { randomUUID } from 'node:crypto'
import type { Sql } from '../db/transaction.ts'
import type { Identity } from '../auth/authenticate.ts'
import { resolve } from '../auth/principal.ts'
import { accept, invite, workspace, requireAdmin, membership } from '../admin/memberships.ts'
import { audit } from '../telemetry/audit.ts'

export async function admin(
  db: Sql,
  user: Identity,
  tenant: string,
  route: string,
  body: Record<string, string>,
) {
  const check = (...keys: string[]) => {
    if (Object.keys(body).length !== keys.length || keys.some((k) => typeof body[k] !== 'string' || !body[k]))
      throw Error('bad_request')
  }
  const claim = /^POST \/invitations\/([^/]+)\/accept$/.exec(route)
  if (claim) {
    check()
    return { principal_id: await accept(db, tenant, claim[1], user) }
  }
  const actor = await resolve(db, user, tenant)
  if (/^\w+ \/(connections|discoveries|sources|operations)\b/.test(route)) return operations(db, route, body)
  if (route === 'GET /session') {
    check()
    const {
      rows: [t],
    } = await db.query('select authz_version from lake.tenants')
    return { actor_id: actor.actorId, tenant_id: tenant, authz_version: t.authz_version }
  }
  await requireAdmin(db)
  if (route === 'POST /workspaces') {
    check('name')
    return { workspace_id: await workspace(db, body.name), name: body.name }
  }
  if (route === 'POST /principals') {
    check('issuer', 'subject', 'display_name')
    if (body.issuer !== user.issuer) throw Error('invalid_issuer')
    const id = randomUUID()
    await db.query(
      'insert into lake.principals(tenant_id,principal_id,issuer,subject,display_name) values($1,$2,$3,$4,$5)',
      [tenant, id, body.issuer, body.subject, body.display_name],
    )
    await audit(db, id, 'register')
    return { principal_id: id, display_name: body.display_name, status: 'registered' }
  }
  if (route === 'POST /invitations') {
    check('workspace_id', 'principal_id', 'role', 'expires_at')
    return {
      invitation_id: await invite(db, body.workspace_id, body.principal_id, body.role, body.expires_at),
    }
  }
  const edit = /^(PATCH|DELETE) \/workspaces\/([^/]+)\/members\/([^/]+)$/.exec(route)
  if (edit) {
    if (edit[1] === 'DELETE') check()
    else check('role')
    await membership(db, edit[2], edit[3], edit[1] === 'DELETE' ? null : (body.role as 'manager' | 'member'))
    return {}
  }
  throw Error('unsupported')
}
