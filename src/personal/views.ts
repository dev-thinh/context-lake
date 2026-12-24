import type { IncomingHttpHeaders } from 'node:http'
import type { Sql, Principal } from '../db/transaction.ts'
import { loadSnapshot } from '../context/resolve.ts'
import { query } from '../retrieval/service.ts'
import type { Reply } from '../http/idempotency.ts'

type Actor = Principal & { admin: boolean }
type Row = {
  entry_id: string
  workspace_id: string | null
  personal: boolean
  payload: Record<string, unknown>
  version: string
  refs: string[]
}
export async function personal(
  db: Sql,
  actor: Actor,
  method: string,
  path: string,
  body: Record<string, unknown>,
  headers: IncomingHttpHeaders,
): Promise<Reply> {
  const url = new URL(path, 'http://localhost')
  const [, category, id] = url.pathname.split('/')
  const isView = category === 'views'
  const render = (r: Row) => ({ [isView ? 'view_id' : 'annotation_id']: r.entry_id, ...r.payload })
  let current: Row | undefined
  if (id || method === 'GET') {
    const cursor = url.searchParams.get('cursor')
    const limit = Number(url.searchParams.get('limit') ?? 100)
    const rows = (
      await db.query<Row>(
        `select * from lake.personal where category=$1 and ($2::uuid is null or entry_id=$2)
   and ($3::uuid is null or workspace_id=$3) and ($4::uuid is null or entry_id>$4)
   and lake.targets_visible(workspace_id,personal,refs)
   order by entry_id limit $5`,
        [category, id, url.searchParams.get('workspace_id'), cursor, limit + 1],
      )
    ).rows
    if (!id)
      return {
        data: {
          items: rows.slice(0, limit).map(render),
          ...(rows.length > limit ? { next_cursor: rows[limit - 1].entry_id } : {}),
        },
      }
    current = rows[0]
    if (!current) throw Error('NOT_FOUND')
    if (method === 'GET') {
      const data: Record<string, unknown> = render(current)
      if (isView) {
        const next = (await query(db, actor, '/contexts/resolve', {
          ...(current.workspace_id ? { workspace_id: current.workspace_id } : {}),
          sources: data.sources ?? [],
          include_personal: current.personal,
          freshness: { mode: 'cached' },
        })) as { snapshot_id: string }
        data.snapshot_id = next.snapshot_id
        data.snapshot = next
        if (current.workspace_id) data.workspace_id = current.workspace_id
        data.include_personal = current.personal
      }
      return { data, etag: String(current.version) }
    }
    if (headers['if-match'] !== '"' + current.version + '"') throw Error('VERSION_CONFLICT')
    if (method === 'DELETE') {
      if (
        !(
          await db.query('delete from lake.personal where entry_id=$1 and version=$2 returning entry_id', [
            id,
            current.version,
          ])
        ).rows.length
      )
        throw Error('VERSION_CONFLICT')
      return { data: null }
    }
  }
  const { snapshot_id, ...payload } = body
  const pin = await loadSnapshot(db, actor, String(snapshot_id))
  const refs = (
    isView ? body.resource_ids : body.kind === 'my_link' ? [body.from_id, body.to_id] : [body.target_id]
  ) as string[]
  if (new Set(refs).size !== refs.length || !refs.length) throw Error('INVALID_REQUEST')
  if (isView) {
    const positions = body.positions as { resource_id: string }[] | undefined
    if (positions?.some((p) => !refs.includes(p.resource_id))) throw Error('INVALID_REQUEST')
    const sources = body.sources as
      | { source_id: string; mode: string; epoch?: string; published_revision?: string }[]
      | undefined
    if (
      sources?.some(
        (s) =>
          !pin.sources.some(
            (p) =>
              p.source_id === s.source_id &&
              (s.mode === 'latest' || (s.epoch === p.epoch && s.published_revision === p.published_revision)),
          ),
      )
    )
      throw Error('INVALID_REQUEST')
    payload.sources = sources ?? pin.sources.map((p) => ({ source_id: p.source_id, mode: 'latest' }))
  }
  for (let i = 0; i < refs.length; i += 20) {
    const selected = refs.slice(i, i + 20)
    const result = (await query(db, actor, '/inspect', {
      snapshot_id,
      resource_ids: selected,
      max_tokens: 8000,
    })) as { nodes: { id: string }[] }
    if (!selected.every((ref) => result.nodes.some((n) => n.id === ref))) throw Error('NOT_FOUND')
  }
  const values = [category, pin.workspace_id ?? null, pin.include_personal, refs, JSON.stringify(payload)]
  const row = (
    await db.query<Row>(
      id
        ? `update lake.personal set workspace_id=$2,personal=$3,refs=$4,payload=$5,version=version+1
    where category=$1 and entry_id=$6 and version=$7 returning *`
        : `insert into lake.personal(tenant_id,owner_id,category,workspace_id,personal,refs,payload)
   values(current_setting('lake.tenant_id')::uuid,current_setting('lake.actor_id')::uuid,$1,$2,$3,$4,$5) returning *`,
      id ? [...values, id, current!.version] : values,
    )
  ).rows[0]
  if (!row) throw Error('VERSION_CONFLICT')
  return { data: render(row), etag: String(row.version) }
}
