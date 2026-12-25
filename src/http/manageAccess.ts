import { randomUUID } from 'node:crypto'
import type { Sql } from '../db/transaction.ts'
import { invite, bump, workspace, requireAdmin, membership } from '../admin/memberships.ts'
import { actions, grant, type Action } from '../auth/authorize.ts'
import { audit } from '../telemetry/audit.ts'
import { clean, ensure, liveMember, one, uuid, type Context } from './manageCommon.ts'

const members = `select principal_id as membership_id,workspace_id,principal_id,role_name as role,expires_at,etag
 from lake.memberships where workspace_id=$1`
const grants = `select grant_id,grant_id as etag,g.workspace_id,g.source_id as scope_id,'source' as scope_type,
 g.principal_id,g.action,g.expires_at
 from (select tenant_id,workspace_id,source_id,principal_id,expires_at,grant_id,'read' as action from lake.read_scopes
 union all select tenant_id,workspace_id,source_id,principal_id,expires_at,grant_id,action from lake.actions) g
 join lake.workspaces using(tenant_id,workspace_id) join lake.sources using(tenant_id,source_id)
 where not personal`
export async function publicWorkspace({ db }: Context, id: unknown) {
  one((await db.query('select from lake.workspaces where workspace_id=$1 and not personal', [uuid(id)])).rows)
  return String(id)
}
export async function access(ctx: Context) {
  const { db, method, group, id, action, target, body, actor, page, q, match } = ctx
  const get = method === 'GET',
    remove = method === 'DELETE'
  if (get && group === 'workspaces' && !id)
    return page(
      (
        await db.query(
          `select workspace_id,coalesce(name,workspace_id::text) name from lake.workspaces w
  where not personal and ($1 or current_setting('lake.shared_read',true)='on' or exists(select from lake.memberships m where m.workspace_id=w.workspace_id and ${liveMember}))
  order by workspace_id`,
          [actor.admin],
        )
      ).rows,
    )
  if (get && group === 'grants')
    return page(
      (
        await db.query(
          `${grants} and ($1 or principal_id=$2)
   and ($3::uuid is null or source_id=$3) order by grant_id`,
          [actor.admin, actor.actorId, q.get('scope_id')],
        )
      ).rows.map(clean),
    )
  const tenant = await requireAdmin(db)
  if (group === 'graph-mappings') {
    const document = uuid(get ? q.get('document_id') : body.document_id)
    const owner = one(
      (
        await db.query<{ source_id: string; epoch: string }>(
          `select d.source_id,h.epoch::text from lake.documents d join lake.heads h using(tenant_id,source_id)
       where d.document_id=$1 and d.owner_id=$2 and not d.deleted order by h.epoch desc limit 1`,
          [document, actor.actorId],
        )
      ).rows,
    )
    const args = [owner.source_id, owner.epoch]
    if (get)
      return page(
        (
          await db.query(
            `select target_source,target_epoch::text,approval from lake.graph_mappings
       where source_id=$1 and epoch=$2 order by target_source,target_epoch`,
            args,
          )
        ).rows,
      )
    const target = uuid(body.target_source)
    const approval = String(body.approval).trim()
    ensure(approval.length > 0)
    const values = [...args, target, body.target_epoch, approval]
    const approve = body.action === 'approve'
    const result = await db.query(
      approve
        ? `insert into lake.graph_mappings
       select s.tenant_id,$1,$2,s.source_id,h.epoch,$5 from lake.sources s
       join lake.heads h using(tenant_id,source_id)
       where s.source_id=$3 and h.epoch=$4 and s.provider='servicenow' and s.status='active'
       and not exists(select from lake.source_epochs e where e.source_id=s.source_id and e.epoch>h.epoch)
       and exists(select from lake.source_grants g join lake.memberships m using(tenant_id,workspace_id,principal_id)
         where g.source_id=s.source_id and ${liveMember} and (g.expires_at is null or g.expires_at>clock_timestamp()))
       on conflict do nothing returning target_source`
        : `delete from lake.graph_mappings where source_id=$1 and epoch=$2 and target_source=$3
       and target_epoch=$4 and approval=$5 returning target_source`,
      values,
    )
    ensure(result.rows.length === 1, 'stale')
    await audit(db, document, approve ? 'approve' : 'revoke')
    return { document_id: document, action: body.action }
  }
  if (get && group === 'principals')
    return page(
      (
        await db.query(`select principal_id,coalesce(display_name,principal_id::text) display_name,
  case when locked then 'locked' else 'registered' end status from lake.principals order by principal_id`)
      ).rows,
    )
  if (get && group === 'audit')
    return page(
      (
        await db.query(
          `select trace_id event_id,actor_id,operation action,created_at as at,outcome,trace_id request_id
   from lake.audit where ($1::uuid is null or trace_id=$1) order by created_at desc,trace_id`,
          [q.get('request_id')],
        )
      ).rows,
    )
  if (group === 'workspaces' && !id && method === 'POST') {
    const name = String(body.name).trim()
    ensure(name)
    const workspace_id = await workspace(db, name)
    await db.query("insert into lake.memberships values($1,$2,$3,'manager')", [
      tenant,
      workspace_id,
      actor.actorId,
    ])
    await bump(db)
    return { workspace_id, name }
  }
  if (group === 'workspaces' && id) {
    await publicWorkspace(ctx, id)
    if (action === 'members') {
      if (get) return page((await db.query(members + ' order by principal_id', [id])).rows.map(clean))
      const member = uuid(target ?? body.principal_id)
      if (target) match(one((await db.query(members + ' and principal_id=$2', [id, member])).rows).etag)
      if (remove) {
        await membership(db, id, member, null)
        return {}
      }
      ensure(body.role === 'manager' || body.role === 'member')
      if (target) {
        await db.query(
          `update lake.memberships set role_name=$3,expires_at=case when $5 then $4::timestamptz else expires_at end,
    etag=gen_random_uuid() where workspace_id=$1 and principal_id=$2`,
          [id, member, body.role, body.expires_at ?? null, !!body.expires_at],
        )
      } else {
        const result = await db.query(
          `insert into lake.memberships select $1,$2,principal_id,$4,$5::timestamptz
     from lake.principals p where principal_id=$3 and not locked and (administrator or exists(
     select from lake.memberships m join lake.workspaces using(tenant_id,workspace_id)
     where m.principal_id=p.principal_id and not personal and (expires_at is null or expires_at>clock_timestamp())))
     on conflict do nothing returning etag`,
          [tenant, id, member, body.role, body.expires_at ?? null],
        )
        ensure(result.rows.length, 'conflict')
      }
      await bump(db)
      await audit(db, member, 'membership')
      const data = clean(one((await db.query(members + ' and principal_id=$2', [id, member])).rows))
      return { data, etag: data.etag }
    }
    if (action === 'sources') {
      const mounts = `select source_id,workspace_id,w.etag from lake.workspace_sources w join lake.sources using(tenant_id,source_id)
    where workspace_id=$1 and provider<>'file' and status<>'retired'`
      if (get) return page((await db.query(mounts + ' order by source_id', [id])).rows)
      const source = uuid(target ?? body.source_id)
      ensure(!body.workspace_id || body.workspace_id === id)
      if (remove) {
        match(one((await db.query(mounts + ' and source_id=$2', [id, source])).rows).etag)
        for (const table of ['actions', 'source_grants', 'workspace_sources'])
          await db.query('delete from lake.' + table + ' where workspace_id=$1 and source_id=$2', [
            id,
            source,
          ])
      } else {
        const result = await db.query(
          `insert into lake.workspace_sources select $1,$2,source_id from lake.sources
     where source_id=$3 and provider<>'file' and status<>'retired' on conflict do nothing returning source_id`,
          [tenant, id, source],
        )
        ensure(result.rows.length, 'conflict')
      }
      await db.query('update lake.sources set etag=gen_random_uuid() where source_id=$1', [source])
      await audit(db, source, remove ? 'revoke' : 'grant')
      await bump(db)
      if (remove) return {}
      const data = one((await db.query(mounts + ' and source_id=$2', [id, source])).rows)
      return { data, etag: data.etag }
    }
  }
  if (group === 'grants') {
    const row = remove ? one((await db.query(grants + ' and grant_id=$1', [uuid(id)])).rows) : body
    if (remove) match(row.etag)
    const source = uuid(row.scope_id),
      principal = uuid(row.principal_id),
      ability = row.action as Action
    ensure(row.scope_type === 'source' && actions.includes(ability))
    const mount = await db.query(
      `select workspace_id,permission_domain from lake.workspace_sources join lake.sources using(tenant_id,source_id)
   join lake.workspaces using(tenant_id,workspace_id) where source_id=$1 and not personal and (provider<>'file' or $3)
   and ($2::uuid is null or workspace_id=$2)`,
      [source, row.workspace_id ?? null, remove],
    )
    ensure(mount.rows.length === 1)
    const scope = {
      source,
      workspace: String(mount.rows[0].workspace_id),
      domain: String(mount.rows[0].permission_domain),
    }
    const args = [source, scope.workspace, principal, ability]
    const existing = grants + ' and g.source_id=$1 and g.workspace_id=$2 and principal_id=$3 and action=$4'
    if (!remove) ensure(!(await db.query(existing, args)).rows.length, 'conflict')
    await grant(
      db,
      scope,
      principal,
      ability,
      remove ? false : row.expires_at ? new Date(String(row.expires_at)) : null,
    )
    if (remove) return {}
    const data = clean(one((await db.query(existing, args)).rows))
    return { data, etag: data.etag }
  }
  throw Error('not_found')
}

export async function createAccess(
  db: Sql,
  issuer: string,
  path: '/principals' | '/invitations',
  body: Record<string, string>,
) {
  if (path === '/principals') {
    const tenant = await requireAdmin(db)
    if (body.issuer !== issuer) throw Error('invalid_issuer')
    const id = randomUUID()
    await db.query(
      'insert into lake.principals(tenant_id,principal_id,issuer,subject,display_name) values($1,$2,$3,$4,$5)',
      [tenant, id, body.issuer, body.subject, body.display_name],
    )
    await audit(db, id, 'register')
    return { principal_id: id, display_name: body.display_name, status: 'registered' }
  }
  return {
    invitation_id: await invite(db, body.workspace_id, body.principal_id, body.role, body.expires_at),
    expires_at: body.expires_at,
  }
}
