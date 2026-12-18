import type { Sql } from '../db/transaction.ts'
import { requireAdmin, bump } from '../admin/memberships.ts'
import { audit } from '../telemetry/audit.ts'
export const actions = ['read', 'upload', 'manage_connection', 'share', 'sync'] as const
export type Action = (typeof actions)[number]
export type Target = { workspace: string; source: string; domain: string }

export async function grant(
  db: Sql,
  target: Target,
  principal: string,
  action: Action,
  until: Date | null | false,
) {
  const tenant = await requireAdmin(db)
  if (!actions.includes(action)) throw Error('unknown_action')
  const { workspace, source, domain } = target
  const found = await db.query('select from lake.sources where source_id=$1 and permission_domain=$2', [
    source,
    domain,
  ])
  if (!found.rows.length) throw Error('unknown_scope')
  const read = action === 'read'
  const table = read ? 'lake.source_grants' : 'lake.actions'
  const args = [tenant, workspace, source, principal, ...(read ? [] : [action])]
  await db.query(
    `delete from ${table} where tenant_id=$1 and workspace_id=$2 and source_id=$3 and principal_id=$4` +
      (read ? '' : ' and action=$5'),
    args,
  )
  if (until !== false)
    await db.query(`insert into ${table} values($1,$2,$3,$4,${read ? '$5' : '$5,$6'})`, [...args, until])
  await bump(db)
  await audit(db, source, until === false ? 'revoke' : 'grant')
}

// Scope check only. Content always goes through read_resource for version and field ACLs.
export async function authorized(db: Sql, target: Target, action: Action) {
  if (!actions.includes(action)) return false
  const read = action === 'read'
  const result = await db.query(
    `select 1 from ${read ? 'lake.source_grants' : 'lake.actions'} g
    join lake.memberships m using(tenant_id,workspace_id,principal_id)
    join lake.principals p using(tenant_id,principal_id)
    join lake.sources s using(tenant_id,source_id)
    where workspace_id=$1 and source_id=$2 and permission_domain=$3
    and principal_id=current_setting('lake.actor_id')::uuid and not p.locked
    and s.status='active' and (m.expires_at is null or m.expires_at>clock_timestamp())
    and (g.expires_at is null or g.expires_at>clock_timestamp())
    and (s.provider='file' or exists(select from lake.source_connections sc join lake.connections c
      using(tenant_id,connection_id) where sc.source_id=s.source_id and c.verified_version=c.config_version
      and c.verified_until>clock_timestamp())) ${read ? '' : 'and g.action=$4'}`,
    [target.workspace, target.source, target.domain, ...(read ? [] : [action])],
  )
  return result.rows.length > 0
}

type Evidence = {
  source: string
  epoch: string
  resource: string
  revision: string
  version: string
  field: string
}
export async function visibleRelation(
  db: Sql,
  workspace: string,
  relation: { from: Evidence; to: Evidence; evidence: Evidence; inputs: Evidence[] },
) {
  if (!relation.inputs.length) return false
  const dependencies = [relation.from, relation.to, relation.evidence, ...relation.inputs]
  const result = await db.query(
    `select from jsonb_to_recordset($1) d(source uuid,epoch bigint,resource uuid,revision bigint,version uuid,field text)
    cross join lateral lake.read_resource($2,d.source,d.epoch,d.resource,d.revision) r
    where r.version_id=d.version and r.fields ? d.field`,
    [JSON.stringify(dependencies), workspace],
  )
  return result.rows.length === dependencies.length
}
