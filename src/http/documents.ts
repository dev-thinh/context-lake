import type { IncomingMessage } from 'node:http'
import type { Sql } from '../db/transaction.ts'
import { check } from '../connections/manage.ts'
import { admit } from '../documents/upload.ts'
import { semanticEnabled } from '../enrichment/e5.ts'
import { limit } from '../documents/parse.ts'

async function receive(req: IncomingMessage, size: number) {
  const type = req.headers['content-type']
  check(type && /^multipart\/form-data;\s*boundary=/i.test(type))
  let n = 0
  const chunks: Buffer[] = []
  req.setTimeout(15000, () => req.destroy())
  try {
    for await (const chunk of req) {
      n += chunk.length
      check(n <= size && n <= limit + 65536)
      chunks.push(chunk)
    }
  } finally {
    req.setTimeout(0)
  }
  check(n === size)
  const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': type } }).formData()
  check([...form.keys()].every((k) => ['file', 'title', 'scope'].includes(k) && form.getAll(k).length === 1))
  check(!form.has('scope') || form.get('scope') === 'personal')
  const file = form.get('file')
  check(file instanceof File)
  const title = form.get('title') ?? file.name
  check(typeof title === 'string')
  return { name: file.name, title, bytes: Buffer.from(await file.arrayBuffer()) }
}

export async function documents(db: Sql, req: IncomingMessage, root: string) {
  const route = new URL(req.url!, 'http://localhost')
  const [, kind, id, action] =
    /^\/v1\/(documents|operations)(?:\/([0-9a-f-]{36}))?(?:\/(search))?$/.exec(route.pathname) ?? []
  check(kind)
  if (kind === 'operations') {
    check(id && !action && req.method === 'GET')
    const op = (
      await db.query(
        `select u.operation_id,u.document_id,u.state,u.state as stage,
 case when not $2 or d.deleted or u.state='failed' then 'skipped' when e.indexed_revision=h.revision then e.index_state else 'pending' end enrichment
 from lake.uploads u join lake.documents d using(tenant_id,document_id)
 left join lake.heads h on h.source_id=d.source_id and h.epoch=1
 left join lake.enrichment e on e.source_id=h.source_id and e.epoch=h.epoch
 where u.operation_id=$1`,
        [id, semanticEnabled()],
      )
    ).rows[0]
    if (!op) throw Error('NOT_FOUND')
    return {
      operation_id: op.operation_id,
      state: op.state === 'complete' ? 'succeeded' : op.state,
      stage: op.stage,
      enrichment: op.enrichment,
    }
  }
  if (req.method === 'GET') {
    const rows = (
      await db.query(
        `select d.document_id,d.source_id,d.title,d.revision::text as version,d.bytes::text,
         'personal' as scope,case when u.state='complete' then 'published' else u.state end as status,
         u.operation_id,case when not $4 or (u.state='failed' and h.revision is null) then 'skipped' when e.indexed_revision=h.revision then e.index_state else 'pending' end as enrichment from lake.documents d
         left join lake.heads h on h.source_id=d.source_id and h.epoch=1
         left join lake.enrichment e on e.source_id=h.source_id and e.epoch=h.epoch
         join lateral (select operation_id,state from lake.uploads u where u.document_id=d.document_id
           order by created_at desc,operation_id limit 1) u on true
         where not d.deleted and ($1::uuid is null or d.document_id=$1) and ($2::uuid is null or d.document_id>$2)
         order by d.document_id limit $3`,
        [
          id ?? null,
          route.searchParams.get('cursor'),
          Number(route.searchParams.get('limit') ?? 100) + 1,
          semanticEnabled(),
        ],
      )
    ).rows
    if (!id) {
      check(!action)
      const limit = Number(route.searchParams.get('limit') ?? 100)
      return {
        items: rows.slice(0, limit),
        ...(rows.length > limit ? { next_cursor: rows[limit - 1].document_id } : {}),
      }
    }
    if (!rows[0]) throw Error('NOT_FOUND')
    if (!action) return rows[0]
    const q = route.searchParams.get('q')
    check(q && q.length <= 160)
    return {
      items: (await db.query('select * from lake.lexical($1,$2,$3)', [id, rows[0].source_id, q])).rows,
    }
  }
  const key = req.headers['idempotency-key'],
    match = req.headers['if-match']?.replace(/^"(\d+)"$/, '$1')
  check(
    !action &&
      typeof key === 'string' &&
      (id
        ? (req.method === 'PUT' || req.method === 'DELETE') &&
          match &&
          (/^[1-9]\d*$/.test(match) || (match === '0' && req.method === 'DELETE'))
        : req.method === 'POST' && !match),
  )
  const remove = req.method === 'DELETE'
  const size = remove ? 0 : Number(req.headers['content-length'])
  if (size > limit + 65536) throw Error('INPUT_TOO_LARGE')
  const accepted = await admit(db, root, { key, doc: id, match, remove, size }, () => receive(req, size))
  return remove ? { operation_id: accepted.operation_id } : accepted
}
