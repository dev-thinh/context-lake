import type { Sql } from '../db/transaction.ts'
import { ensure, uuid, type Actor } from '../http/manageCommon.ts'
import { loadSnapshot } from './resolve.ts'
import { audit } from '../telemetry/audit.ts'
import type { Node } from '../graph/visibility.ts'

export async function decisions(db: Sql, sources: { source_id: string; epoch: string }[]) {
  const { rows } = await db.query<{ source_id: string; decision: string | null }>(
    `select source_id,lake.decision(source_id,epoch) decision
    from jsonb_to_recordset($1) r(source_id uuid,epoch bigint) join lake.sources s using(source_id)
    where current_setting('lake.shared_read',true) is distinct from 'on'
      and (s.developer_required or (s.provider='servicenow' and current_setting('lake.developer',true)='strict'))
    order by source_id`,
    [JSON.stringify(sources)],
  )
  ensure(!rows.some((r) => !r.decision), 'AUTHZ_UNAVAILABLE')
  return rows.map((r) => r.decision)
}

// Only projected, inline fields with an explicit history grant may be compared.
export async function developer(db: Sql, actor: Actor, body: Record<string, unknown>) {
  const pin = await loadSnapshot(db, actor, uuid(body.snapshot_id))
  const source = pin.sources.find((s) => s.source_id === body.source_id)
  ensure(source && pin.workspace_id, 'NOT_FOUND')
  const args = [pin.workspace_id, source.source_id, source.epoch, uuid(body.resource_id)]
  async function version(revision: string | null) {
    if (!revision) return
    return (
      await db.query<{ version_id: string; fields: Record<string, unknown>; compare: boolean }>(
        `
      select v.version_id,v.fields,d.compare from lake.read_resource($1,$2,$3,$4,$5) v
      join lake.developer_fields d using(version_id)
      where source_id=$2 and epoch=$3 and resource_id=$4 and decision_id=lake.decision($2,$3)`,
        [...args, revision],
      )
    ).rows[0]
  }
  const current = await version(source.published_revision)
  ensure(current, 'NOT_FOUND')
  if (!pin.include_personal) return { current: current.version_id, updates: [] }
  const { rows } = await db.query<{
    update_set: string
    captured: string | null
    baseline: string | null
    preference: string | null
  }>(
    `
    select update_set,captured::text,baseline::text,preference from lake.developer_work
    where source_id=$1 and epoch=$2 and resource_id=$3 and decision_id=lake.decision($1,$2)
    and ($4::uuid is null or update_set=$4) order by update_set limit 100`,
    [...args.slice(1), body.update_set_id],
  )
  const updates = []
  for (const r of rows) {
    const captured = await version(r.captured)
    const baseline = await version(r.baseline)
    if (r.captured && !captured) continue
    const diff = (v: typeof captured) =>
      v?.compare && current.compare
        ? Object.keys(v.fields)
            .filter(
              (k) =>
                Object.hasOwn(current.fields, k) &&
                typeof v.fields[k] === 'string' &&
                typeof current.fields[k] === 'string' &&
                v.fields[k] !== current.fields[k],
            )
            .map((field) => ({ field, before: v.fields[field], after: current.fields[field] }))
        : undefined
    updates.push({
      update_set_id: r.update_set,
      layout: r.preference,
      captured: captured?.version_id ?? null,
      baseline: baseline?.version_id ?? null,
      changes: diff(captured),
      baseline_changes: diff(baseline),
    })
  }
  return { current: current.version_id, updates }
}

export async function impact(db: Sql, node: Node | undefined, change: unknown) {
  const basic = {
    scope: 'visible',
    risk: 'unknown',
    confidence: 'unknown',
    conclusion: 'VISIBLE_ONLY',
    message:
      'Đã phân tích trong phạm vi bạn được xem. Cần review bổ sung để xác nhận tác động toàn instance.',
  }
  if (!node || process.env.LAKE_APPROVED_IMPACT !== 'true') return basic
  // No privileged graph query. Read only a separately approved, expiring code.
  const { rows } = await db.query(
    `select conclusion from lake.impact_disclosures
    where source_id=$1 and epoch=$2 and resource_id=$3 and version_id=$4 and change_type=$5
    and valid_until>clock_timestamp() and decision_id=lake.decision($1,$2)
    and (select count(*) from lake.audit where actor_id=current_setting('lake.actor_id')::uuid
      and operation='impact' and created_at>clock_timestamp()-interval '1 minute')<10`,
    [node.source, node.epoch, node.id, node.version, change],
  )
  if (!rows.length) return basic
  await audit(db, node.id, 'impact')
  const conclusion = rows[0].conclusion
  return {
    ...basic,
    conclusion,
    message:
      conclusion === 'CHECK_WRITE'
        ? 'Cần kiểm tra quyền ghi trường này.'
        : 'Thay đổi cần được review trước khi triển khai.',
  }
}
