import { defaults, lockUnit } from '../usage/ledger.ts'
import { requireAdmin } from '../admin/memberships.ts'
import { ensure, uuid, type Context } from './manageCommon.ts'
import type { Reply } from './idempotency.ts'

export async function usage({ actor, db, body, method, group, id, q, page, match }: Context): Promise<Reply> {
  const quotas = group === 'quotas'
  if (quotas) await requireAdmin(db)
  const columns = 'scope_type,scope_id,unit,period,ceiling::float8 as "limit"'
  if (method === 'GET') {
    const { rows } = await db.query(
      `select ${columns},${
        quotas
          ? 'quota_id,etag'
          : `used::float8,reserved::float8,available::float8,
      reset_at,(used+reserved)*5>=ceiling*4 warning`
      } from lake.balances
      where ($1 or (scope_type='principal' and scope_id=$2))
      and ($3::uuid is null or scope_id=$3) and ($4::text is null or period=$4)
      order by scope_type,scope_id,unit,period`,
      [actor.admin, actor.actorId, q.get('scope_id'), q.get('period')],
    )
    return { data: page(rows) }
  }
  const { scope_type, scope_id, period, unit, limit } = body
  ensure(typeof unit === 'string' && Object.hasOwn(defaults, unit))
  uuid(scope_id)
  if (scope_type === 'tenant') ensure(scope_id === actor.tenantId)
  else
    ensure(
      (
        await db.query(
          scope_type === 'principal'
            ? 'select from lake.principals where principal_id=$1'
            : 'select from lake.workspaces where workspace_id=$1 and not personal',
          [scope_id],
        )
      ).rows.length,
    )
  await lockUnit(db, unit)
  const args = [actor.tenantId, scope_type, scope_id, unit, period, limit]
  const returning = ' returning ' + columns + ',quota_id,etag'
  if (id) {
    const old = (
      await db.query('select etag,available,ceiling from lake.balances where quota_id=$1', [uuid(id)])
    ).rows[0]
    ensure(old, 'NOT_FOUND')
    match(old.etag)
    ensure(Number(limit) >= Number(old.ceiling) - Number(old.available), 'QUOTA_EXCEEDED')
  }
  const data = (
    await db.query<{ etag: string; quota_id: string }>(
      id
        ? 'update lake.quotas set ceiling=$6,etag=gen_random_uuid() where (tenant_id,scope_type,scope_id,unit,period,quota_id)=($1,$2,$3,$4,$5,$7)' +
            returning
        : 'insert into lake.quotas(tenant_id,scope_type,scope_id,unit,period,ceiling) values($1,$2,$3,$4,$5,$6)' +
            returning,
      id ? [...args, id] : args,
    )
  ).rows[0]
  ensure(data)
  ensure(
    (await db.query('select from lake.balances where quota_id=$1 and available>=0', [data.quota_id])).rows
      .length,
    'QUOTA_EXCEEDED',
  )
  return { data, etag: data.etag }
}
