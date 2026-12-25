import { semanticEnabled } from '../enrichment/e5.ts'
import { approve, preview } from '../connections/manage.ts'
import { selectorKey, type Selection } from '../sources/identity.ts'
import { refresh } from '../sync/inbox.ts'
import { audit } from '../telemetry/audit.ts'
import { bump, requireAdmin } from '../admin/memberships.ts'
import { ensure, one, uuid, liveAction, canSync, type Context, type Row } from './manageCommon.ts'
import { latest, operations } from './manageJobs.ts'
import { publicWorkspace } from './manageAccess.ts'

const readable = `exists(select from lake.read_scopes g
 where g.source_id=s.source_id and ($2::uuid is null or g.workspace_id=$2) and g.principal_id=current_setting('lake.actor_id')::uuid
 and (g.expires_at is null or g.expires_at>clock_timestamp()))`
const connected = `(c.verified_version=c.config_version and c.verified_until>clock_timestamp()
  and (t.source_id is null or (c.config_version=t.config_version and c.probe_hash=t.probe_hash)))`
async function list(ctx: Context) {
  const { db, id, q, actor, page } = ctx
  const rows = (
    await db.query(
      `select distinct s.source_id,s.name,s.provider,s.etag,s.selection,
 jsonb_build_object('mode',case when s.local_semantic then 'selective' else 'off' end) embedding_policy,
 case when not s.local_semantic then 'skipped' when e.indexed_revision=h.revision then e.index_state else 'pending' end enrichment,
 case when s.provider='file' then s.status when ${connected} is not true or
  (current_setting('lake.shared_read',true) is distinct from 'on' and (s.developer_required or current_setting('lake.developer',true)='strict') and lake.decision(s.source_id,coalesce(t.epoch,1)) is null)
  then 'blocked' when t.paused then 'paused' else s.status end status,
 coalesce(t.epoch,1)::text epoch,coalesce(h.revision,0)::text published_revision,
 coalesce(e.enrichment_revision,0)::text enrichment_revision,t.interval_ms,t.reconcile_seconds,
 (select jsonb_agg(jsonb_build_object('partition',p.partition,'coverage',p.coverage,
   'covered_through',to_timestamp(p.success_ms/1000.0)) order by p.partition)
 from lake.sync_parts p where p.source_id=s.source_id and p.epoch=t.epoch) partitions
 from lake.sources s left join lake.streams t using(tenant_id,source_id)
 left join lake.source_connections sc on sc.source_id=s.source_id and (t.source_id is null or sc.connection_id=t.connection_id)
 left join lake.connections c on c.connection_id=sc.connection_id
 left join lake.heads h on h.source_id=s.source_id and h.epoch=coalesce(t.epoch,1)
 left join lake.enrichment e on e.source_id=s.source_id and e.epoch=h.epoch
 where (s.provider='servicenow' or (s.provider='file'
   and exists(select from lake.workspace_sources w join lake.workspaces using(tenant_id,workspace_id) where w.source_id=s.source_id and not personal)
   and ${readable})) and s.status<>'retired' and ($1::uuid is null or s.source_id=$1)
 and ($2::uuid is null or exists(select from lake.workspace_sources w where w.source_id=s.source_id and w.workspace_id=$2))
 and ($3 or exists(select from lake.actions g join lake.memberships m using(tenant_id,workspace_id,principal_id)
 where g.source_id=s.source_id and ($2 is null or g.workspace_id=$2) and g.action in ('sync','manage_connection') and ${liveAction})
 or (s.status='active' and (s.provider='file' or (${connected} and
  (current_setting('lake.shared_read',true)='on' or not s.developer_required and coalesce(current_setting('lake.developer',true),'')<>'strict'
    or lake.decision(s.source_id,coalesce(t.epoch,1)) is not null))) and ${readable})) order by s.source_id`,
      [id ?? null, q.get('workspace_id'), actor.admin],
    )
  ).rows
  const items = rows.map(({ interval_ms, reconcile_seconds, selection, partitions, ...row }) => {
    const parts = (partitions ?? []) as { coverage: string; covered_through: string | null }[]
    const coverage =
      row.provider === 'file' || (parts.length && parts.every((p) => p.coverage === 'complete'))
        ? 'complete'
        : parts.some((p) => p.coverage !== 'unknown')
          ? 'partial'
          : 'unknown'
    return {
      ...row,
      partitions: parts,
      coverage,
      covered_through: coverage === 'complete' ? parts.map((p) => p.covered_through).sort()[0] : null,
      ...(interval_ms
        ? { sync_policy: { interval_seconds: Number(interval_ms) / 1000, reconcile_seconds } }
        : {}),
      ...(actor.admin
        ? {
            selection: (selection as Selection[]).map(({ partition, fields, filterId }) => ({
              partition,
              fields,
              ...(filterId ? { filter_id: filterId } : {}),
            })),
          }
        : {}),
    }
  })
  if (!id) return page(items)
  const data: Row = one(items)
  return { data, etag: data.etag }
}
async function approval(ctx: Context, existing?: Row) {
  const { db, body, id } = ctx
  const workspace = body.workspace_id ? await publicWorkspace(ctx, body.workspace_id) : undefined
  const semantic = body.embedding_policy
    ? (body.embedding_policy as Row).mode === 'selective'
    : !!existing?.local_semantic
  ensure(!semantic || semanticEnabled(), 'UNSUPPORTED_CAPABILITY')
  const policy = body.sync_policy as Row | undefined
  const interval_ms = policy ? Number(policy.interval_seconds) * 1000 : Number(existing?.interval_ms)
  const reconcile = policy?.reconcile_seconds ?? existing?.reconcile_seconds
  const connection_id = uuid(body.connection_id ?? existing?.connection_id)
  const proposal = {
    connection_id,
    discovery_id: uuid(body.discovery_id),
    interval_ms,
    selection: (body.selection as { partition: string; fields: string[]; filter_id?: string }[]).map(
      ({ partition, fields, filter_id }) => ({ partition, fields, filterId: filter_id }),
    ),
  }
  const p = await preview(db, proposal)
  const key = selectorKey(p.selection)
  if (existing) {
    ensure(existing.connection_id === connection_id, 'conflict')
    if (existing.selector !== key) {
      ensure(Number(existing.mounts) <= 1, 'conflict')
      await db.query(
        "update lake.sources set selection=$2,selector_key=decode($3,'hex') where source_id=$1",
        [id, JSON.stringify(p.selection), key],
      )
    }
  } else {
    const prior = (
      await db.query(
        `select t.*,s.status,s.local_semantic from lake.sources s join lake.streams t using(tenant_id,source_id)
   where provider=$1 and external_container_id=$2 and permission_domain=$3 and selector_key=decode($4,'hex')`,
        [p.provider, p.containerId, p.permissionDomain, key],
      )
    ).rows[0]
    if (prior) {
      ensure(prior.status === 'active', 'conflict')
      ensure(
        prior.local_semantic === semantic &&
          prior.interval_ms === interval_ms &&
          prior.reconcile_seconds === reconcile &&
          prior.connection_id === connection_id,
        'conflict',
      )
      if (prior.fingerprint === p.fingerprint) {
        if (workspace) {
          const added = await db.query(
            `insert into lake.workspace_sources values($1,$2,$3) on conflict do nothing returning etag`,
            [ctx.actor.tenantId, workspace, prior.source_id],
          )
          if (added.rows.length) {
            await db.query('update lake.sources set etag=gen_random_uuid() where source_id=$1', [
              prior.source_id,
            ])
            await audit(db, String(prior.source_id), 'grant')
            await bump(db)
          }
        }
        return { source_id: prior.source_id, reused: true }
      }
    }
  }
  const now = Date.now()
  const { source_id } = await approve(
    db,
    proposal,
    p.fingerprint,
    workspace,
    String(body.name ?? existing?.name ?? p.containerId),
    now,
    !!existing,
  )
  ensure(!id || id === source_id, 'conflict')
  // Personal verification and the embedding worker still need the original owner's binding.
  if (workspace && !existing && ctx.actor.admin) {
    await db.query(
      `insert into lake.source_grants(tenant_id, workspace_id, source_id, principal_id)
       select tenant_id,workspace_id,$2,principal_id from lake.memberships
       where workspace_id=$1 and principal_id=$3 and (expires_at is null or expires_at>now())
       on conflict do nothing`,
      [workspace, source_id, ctx.actor.actorId],
    )
  }
  await db.query('update lake.sources set local_semantic=$2 where source_id=$1', [source_id, semantic])
  await db.query(
    'update lake.streams set reconcile_seconds=$2,reconcile_at=$3,paused=false where source_id=$1',
    [source_id, reconcile, now + Number(reconcile) * 1000],
  )
  await db.query('update lake.sources set etag=gen_random_uuid() where source_id=$1', [source_id])
  await bump(db)
  const job = await latest(ctx, source_id)
  return existing ? job : { source_id, ...job }
}
async function signal(ctx: Context) {
  const { db, id, actor, body, action } = ctx
  const row = one(
    (
      await db.query(
        `select s.permission_domain,t.epoch,t.stage,t.paused,t.finished,s.selection,
 (select g.workspace_id from lake.actions g join lake.memberships m using(tenant_id,workspace_id,principal_id)
 where g.source_id=s.source_id and g.action='sync' and ${liveAction} limit 1) workspace_id
 from lake.sources s join lake.streams t using(tenant_id,source_id) where s.source_id=$1 and ($2 or ${canSync}) for update of t`,
        [id, actor.admin],
      )
    ).rows,
  )
  ensure(!row.paused, 'conflict')
  const mode = action === 'refresh' ? 'refresh' : String(body.mode)
  if (mode === 'initial') ensure(String(row.finished) === '0', 'conflict')
  if (body.partitions)
    ensure(
      (body.partitions as string[]).every((name) =>
        (row.selection as Selection[]).some((p) => p.partition === name),
      ),
    )
  let external: string | undefined
  if (body.resource_ids) {
    const ids = (body.resource_ids as string[]).map(uuid)
    const available = await db.query('select * from lake.refresh_targets($1,$2,$3)', [id, row.epoch, ids])
    ensure(available.rows.length === ids.length, 'forbidden')
    if (ids.length === 1) external = String(available.rows[0].external_id)
  }
  await refresh(
    db,
    {
      source: id,
      workspace: String(row.workspace_id ?? actor.tenantId),
      domain: String(row.permission_domain),
    },
    Date.now(),
    external,
    ['full', 'initial', 'reconcile'].includes(mode),
  )
  return latest(ctx, id, mode)
}
export async function sources(ctx: Context) {
  const { db, method, id, action, body, match, actor } = ctx
  if (action === 'runs') return operations(ctx)
  if (method === 'GET' && action !== 'deletion-preview') return list(ctx)
  if (action === 'sync' || action === 'refresh') return signal(ctx)
  await requireAdmin(db)
  if (!id) return approval(ctx)
  const row = one(
    (
      await db.query(
        `select s.name,s.etag,s.local_semantic,t.epoch,t.connection_id,t.reconcile_seconds,t.interval_ms,t.paused,
 encode(s.selector_key,'hex') selector,(select count(*) from lake.workspace_sources w where w.source_id=s.source_id) mounts
 from lake.sources s join lake.streams t using(tenant_id,source_id)
 where s.source_id=$1 and s.status<>'retired' for update of s,t`,
        [id],
      )
    ).rows,
  )
  if (action === 'deletion-preview') {
    ensure(Number(row.mounts) <= 100, 'UNSUPPORTED_CAPABILITY')
    await db.query(
      `insert into lake.audit(tenant_id,actor_id,target_id,operation,outcome,reason)
  values($1,$2,$3,'deletion_preview','ok','allowed')`,
      [actor.tenantId, actor.actorId, row.etag],
    )
    const visible_workspace_ids = (
      await db.query(
        'select workspace_id from lake.workspace_sources where source_id=$1 order by workspace_id limit 100',
        [id],
      )
    ).rows.map((r) => r.workspace_id)
    return {
      data: {
        source_id: id,
        visible_workspace_ids,
        requires_admin: true,
        retention_summary: 'Access stops immediately. Stored versions follow retention policy.',
      },
      etag: row.etag,
    }
  }
  match(row.etag)
  if (body.selection) return approval(ctx, row)
  const remove = method === 'DELETE',
    paused = body.status === 'paused'
  if (remove) {
    const reviewed = await db.query(
      `select from lake.audit where actor_id=$1 and target_id=$2 and operation='deletion_preview'
    and created_at>clock_timestamp()-interval '15 minutes'`,
      [actor.actorId, row.etag],
    )
    ensure(reviewed.rows.length, 'stale')
  }
  ensure(
    remove || (Object.keys(body).length === 1 && ['active', 'paused'].includes(String(body.status))),
    'UNSUPPORTED_CAPABILITY',
  )
  if (remove || paused) {
    await db.query(
      `update lake.streams set paused=true,stage=case when stage in ('queued','running') then 'cancelled' else stage end,
   generation=generation+1,lease_until=null where source_id=$1`,
      [id],
    )
    await db.query('update lake.reservations set settled=true where source_id=$1 and not settled', [id])
  } else {
    const result = await db.query(
      `update lake.streams t set paused=false,force_full=true,next_due=0,
   stage=case when stage='cancelled' then 'queued' else stage end
   from lake.connections c where t.source_id=$1 and t.connection_id=c.connection_id and ${connected} returning source_id`,
      [id],
    )
    ensure(result.rows.length, 'SOURCE_UNAVAILABLE')
  }
  await db.query(
    "update lake.sources set etag=gen_random_uuid(),status=case when $2 then 'retired' else status end where source_id=$1",
    [id, remove],
  )
  await bump(db)
  const mode = remove ? 'remove' : paused ? 'pause' : 'resume'
  await audit(db, id, remove ? 'remove' : paused ? 'pause' : 'approve')
  return one(
    (
      await db.query(
        `insert into lake.run_history(tenant_id,source_id,epoch,watermark,mode,state,finished_at)
 values($1,$2,$3,0,$4,'succeeded',clock_timestamp()) returning operation_id`,
        [actor.tenantId, id, row.epoch, mode],
      )
    ).rows,
  )
}
