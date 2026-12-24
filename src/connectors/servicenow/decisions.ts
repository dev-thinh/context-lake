import type { Sql } from '../../db/transaction.ts'
import { ensure, uuid } from '../../http/manageCommon.ts'

// Input from the source owner's trusted verifier only. Never called by REST,
// MCP, a crawler or a model. The caller owns the transaction and DB role.
export type Decision = {
  tenant_id: string
  source_id: string
  epoch: string
  connection_id: string
  config_version: string
  actor_id: string
  sys_id: string
  verified_at: string
  valid_until: string
  records: { resource_id: string; version_id: string; fields: string[]; history: boolean; compare: boolean }[]
  updates?: {
    resource_id: string
    update_set: string
    captured: string | null
    baseline: string | null
    preference?: 'compact' | 'expanded'
  }[]
}
export async function acceptDecision(db: Sql, d: Decision) {
  const scope = [uuid(d.tenant_id), uuid(d.source_id), d.epoch, uuid(d.actor_id)]
  ensure(/^[a-f0-9]{32}$/.test(d.sys_id) && Array.isArray(d.records))
  ensure(
    d.records.every(
      (r) =>
        Array.isArray(r.fields) &&
        r.fields.length > 0 &&
        r.fields.every((f) => typeof f === 'string' && f.length > 0) &&
        typeof r.history === 'boolean' &&
        typeof r.compare === 'boolean',
    ),
  )
  const { rows } = await db.query(
    `select from lake.sources s join lake.source_connections sc using(tenant_id,source_id)
    join lake.connections c using(tenant_id,connection_id) join lake.principals p using(tenant_id)
    where s.tenant_id=$1 and s.source_id=$2 and s.status='active' and s.provider='servicenow'
    and (select max(epoch) from lake.source_epochs e where e.tenant_id=$1 and e.source_id=$2)=$3
    and p.principal_id=$4 and not p.locked and p.kind='user' and c.connection_id=$5 and c.config_version=$6
    and c.config_version=c.verified_version and c.state='verified'
    and $7::timestamptz<=clock_timestamp() and $8::timestamptz>clock_timestamp() and $8<=c.verified_until for update of s`,
    [...scope, uuid(d.connection_id), d.config_version, d.verified_at, d.valid_until],
  )
  ensure(rows.length === 1, 'AUTHZ_UNAVAILABLE')
  const old = (
    await db.query(
      `select verified_at<$5::timestamptz newer from lake.developer_access
    where (tenant_id,source_id,epoch,actor_id)=($1,$2,$3,$4)`,
      [...scope, d.verified_at],
    )
  ).rows[0]
  ensure(!old || old.newer, 'VERSION_CONFLICT')
  if (old)
    await db.query(
      'delete from lake.developer_access where (tenant_id,source_id,epoch,actor_id)=($1,$2,$3,$4)',
      scope,
    )
  const access = await db.query(
    `insert into lake.developer_access
    (tenant_id,source_id,epoch,actor_id,sys_id,verified_at,valid_until,config_version)
    values($1,$2,$3,$4,$5,$6,$7,$8) returning decision_id`,
    [...scope, d.sys_id, d.verified_at, d.valid_until, d.config_version],
  )
  const params = [...scope, access.rows[0].decision_id]
  await db.query(
    `insert into lake.developer_fields
    select $1,$2,$3,$4,$5,resource_id,version_id,fields,history,compare from jsonb_to_recordset($6)
    r(resource_id uuid,version_id uuid,fields text[],history boolean,compare boolean)`,
    [...params, JSON.stringify(d.records)],
  )
  // No untrusted payload, script, preference key or field value is imported here.
  await db.query(
    `insert into lake.developer_work
    select $1,$2,$3,$4,$5,resource_id,update_set,captured,baseline,preference from jsonb_to_recordset($6)
    r(resource_id uuid,update_set uuid,captured bigint,baseline bigint,preference text)`,
    [...params, JSON.stringify(d.updates ?? [])],
  )
}
