import {
  bind,
  changeConnection,
  requestProbe,
  canManage,
  type Catalog,
  type Input,
} from '../connections/manage.ts'
import { origins } from './connections.ts'
import { ensure, one, uuid, type Context } from './manageCommon.ts'
import { audit } from '../telemetry/audit.ts'

export async function connections(ctx: Context) {
  const { db, actor, method, group, id, action, body, match, page } = ctx
  if (group === 'connectors') {
    ensure(actor.admin, 'forbidden')
    return {
      items: [
        {
          provider: 'servicenow',
          version: '1',
          enabled: origins().size > 0,
          capabilities: { delta: false, events: false, inventory: true, verify: false },
        },
      ],
    }
  }
  if (group === 'access-domains') {
    ensure(actor.admin, 'forbidden')
    return page(
      (
        await db.query(`select permission_domain access_domain_id,min(name) name from lake.connections
   where origin is not null and state<>'removed' group by permission_domain order by permission_domain`)
      ).rows,
    )
  }
  if (group === 'discoveries') {
    const record = one(
      (
        await db.query(
          `select p.operation_id discovery_id,p.connection_id,p.config_version::text,
   case when p.state='complete' then 'succeeded' else p.state end state,d.expires_at,d.catalog,d.unavailable
   from lake.probes p join lake.connections c using(tenant_id,connection_id,config_version)
   left join lake.discovery d using(tenant_id,connection_id,config_version,discovery_id,probe_hash)
   where p.operation_id=$1 and p.kind='discover' and ($2 or ${canManage})
   and (p.state<>'complete' or (d.expires_at>clock_timestamp() and c.verified_until>clock_timestamp()))`,
          [uuid(id), actor.admin],
        )
      ).rows,
    )
    const { catalog, unavailable, expires_at, ...result } = record
    if (!catalog) return result
    const partitions = (catalog as Catalog).map((p) => ({
      partition: p.partition,
      fields: p.fields,
      status: 'available',
      required_fields: p.mandatory ?? [],
      filter_ids: p.filters,
      estimated_rows: p.estimatedRows ?? null,
    }))
    return {
      ...result,
      expires_at,
      partitions: [...partitions, ...(unavailable as unknown[])],
      estimate: { requests: partitions.length * 3, bytes: null, embedding_tokens: 0 },
    }
  }
  const read = async (key?: string) =>
    (
      await db.query(
        `select connection_id,config_version::text,name,origin base_url,provider,
 permission_domain as access_domain_id,case when state='removed' then 'revoked' when state='paused' then 'disabled'
 when exists(select from lake.probes p where p.connection_id=c.connection_id and p.kind='test' and p.state='queued') then 'draft'
 when state='failed' then 'error' when state='verified' and verified_until<=clock_timestamp() then 'expired'
 when state='verified' then 'verified' else 'draft' end status
 from lake.connections c where origin is not null and ($1::uuid is null or connection_id=$1)
 and ($2 or ${canManage}) order by connection_id`,
        [key ?? null, actor.admin],
      )
    ).rows
  const detail = async (key: string) => {
    const data = one(await read(key))
    return { data, etag: data.config_version }
  }
  if (!id) {
    if (method === 'GET') return page(await read())
    uuid(body.access_domain_id)
    const created = await bind(db, body as Input, origins())
    return detail(created.connection_id)
  }
  uuid(id)
  if (method === 'GET') return detail(id)
  if (action === 'test' || action === 'discover') {
    const job = await requestProbe(db, id, action)
    await audit(db, id, action === 'test' ? 'probe' : 'discover')
    if (action === 'discover') return { discovery_id: job.operation_id, operation_id: job.operation_id }
    return detail(id)
  }
  match((await detail(id)).etag)
  if (method === 'DELETE') {
    await changeConnection(db, id, 'remove')
    return {}
  }
  await changeConnection(db, id, 'rotate', String(body.secret_ref))
  return detail(id)
}
