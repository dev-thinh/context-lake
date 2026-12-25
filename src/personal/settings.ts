import { randomUUID } from 'node:crypto'
import type { Sql } from '../db/transaction.ts'
import type { Reply } from '../http/idempotency.ts'
import { ensure, uuid, liveMember, type Context, type Row } from '../http/manageCommon.ts'
import { clean } from '../documents/parse.ts'
import { reserve, settle } from '../usage/ledger.ts'
import { digest } from '../resources/normalize.ts'

type Entry = {
  entry_id: string
  workspace_id: string | null
  payload: Row
  version: string
  sources: string[] | null
}
const visible = `select entry_id,workspace_id,payload,version::text,
 lake.collection_sources(workspace_id,refs,array(select jsonb_array_elements_text(payload->'source_ids'))::uuid[]) sources
 from lake.personal where category='collections'`
export async function collections(db: Sql, workspace: string | undefined, ids: string[]) {
  const { rows } = await db.query<Entry>(
    visible + ' and workspace_id is not distinct from $1 and entry_id=any($2::uuid[])',
    [workspace, ids],
  )
  ensure(rows.length === ids.length && rows.every((r) => r.sources), 'FORBIDDEN')
  return [...new Set(rows.flatMap((r) => r.sources!))]
}

export async function settings(ctx: Context): Promise<Reply> {
  const { db, actor, method, group, id, q, body, page, match } = ctx
  const workspace = body.workspace_id ?? q.get('workspace_id')
  if (workspace != null)
    ensure(
      (
        await db.query(
          `select from lake.workspaces w where w.workspace_id=$1 and not personal
    and (current_setting('lake.shared_read',true)='on' or exists(
      select from lake.memberships m where m.workspace_id=w.workspace_id and ${liveMember}))`,
          [uuid(workspace)],
        )
      ).rows.length,
      'FORBIDDEN',
    )
  if (group === 'session-files') {
    await db.query('delete from lake.session_files where expires_at<=statement_timestamp()')
    if (method === 'GET') {
      return {
        data: page(
          (
            await db.query(
              `select file_id,name,body as text,expires_at from lake.session_files
        where workspace_id is not distinct from $1 and expires_at>clock_timestamp() order by file_id`,
              [workspace],
            )
          ).rows,
        ),
      }
    }
    if (method === 'DELETE') {
      match('1')
      ensure(
        (await db.query('delete from lake.session_files where file_id=$1 returning 1', [uuid(id)])).rows
          .length,
        'NOT_FOUND',
      )
      return { data: null }
    }
    const file = randomUUID(),
      key = 'session:' + file
    const text = String(body.text),
      amount = Buffer.byteLength(text)
    clean(text)
    clean(String(body.name))
    ensure(amount <= 65536 && text.trim())
    await reserve(db, { key, actor: actor.actorId, unit: 'session_bytes', amount, input: digest(text) })
    const data = (
      await db.query(
        `insert into lake.session_files values($1,$2,$3,$4,$5,$6,
      least(clock_timestamp()+$7*interval '1 second',to_timestamp(nullif(current_setting('lake.session_expiry',true),'')::float8)))
      returning file_id,expires_at`,
        [actor.tenantId, actor.actorId, file, workspace, body.name, text, body.ttl_seconds],
      )
    ).rows[0]
    await settle(db, key, amount)
    return { data, etag: '1' }
  }
  const pref = group === 'preferences'
  const render = (r: Entry) => (pref ? r.payload : { ...r.payload, collection_id: r.entry_id })
  if (method === 'GET' || id || pref) {
    const { rows } = await db.query<Entry>(
      pref
        ? "select entry_id,payload,version::text from lake.personal where category='preferences' and workspace_id is not distinct from $1"
        : visible +
            ' and ($1::uuid is null or workspace_id=$1) and ($2::uuid is null or entry_id=$2) order by entry_id',
      pref ? [workspace] : [method === 'GET' ? workspace : null, id],
    )
    if (!pref && !id) return { data: page(rows.filter((r) => r.sources).map(render)) }
    const old = rows[0]
    if (!pref) ensure(old && (old.sources || method === 'DELETE'), 'NOT_FOUND')
    const etag = old?.version ?? '0'
    if (method === 'GET')
      return { data: old ? render(old) : { include_personal: true, default_mode: 'cached' }, etag }
    match(etag)
    if (method === 'DELETE') {
      ensure(
        (await db.query('delete from lake.personal where entry_id=$1 and version=$2 returning 1', [id, etag]))
          .rows.length,
        'stale',
      )
      return { data: null }
    }
    if (old) {
      if (!pref) await validateCollection(db, workspace, body)
      const saved = (
        await db.query<Entry>(
          `update lake.personal set payload=$1,refs=$2,workspace_id=$3,version=version+1
        where entry_id=$4 and version=$5 returning *`,
          [JSON.stringify(body), body.resource_ids ?? [], workspace, old.entry_id, etag],
        )
      ).rows[0]
      ensure(saved, 'stale')
      return { data: render(saved), etag: String(saved.version) }
    }
  }
  if (!pref) await validateCollection(db, workspace, body)
  const saved = (
    await db.query<Entry>(
      `insert into lake.personal(tenant_id,owner_id,category,workspace_id,personal,refs,payload)
    values($1,$2,$3,$4,true,$5,$6) returning *`,
      [actor.tenantId, actor.actorId, group, workspace, body.resource_ids ?? [], JSON.stringify(body)],
    )
  ).rows[0]
  return { data: render(saved), etag: '1' }
}
async function validateCollection(db: Sql, workspace: unknown, body: Row) {
  const refs = (body.resource_ids ?? []) as string[],
    sources = (body.source_ids ?? []) as string[]
  ensure(new Set(sources).size === sources.length && String(body.name).trim())
  ensure(
    (await db.query('select lake.collection_sources($1,$2,$3) ids', [workspace, refs, sources])).rows[0].ids,
    'NOT_FOUND',
  )
}
