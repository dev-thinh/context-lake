import type { IncomingMessage } from 'node:http'
import type { Sql } from '../db/transaction.ts'
import { check } from '../connections/manage.ts'
import { admit } from '../documents/upload.ts'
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
        'select operation_id,document_id,state,state as stage from lake.uploads where operation_id=$1',
        [id],
      )
    ).rows[0]
    check(op)
    return op
  }
  if (req.method === 'GET') {
    const rows = (
      await db.query(
        `select document_id,source_id,title,revision,bytes from lake.documents
 where not deleted and revision>0 and ($1::uuid is null or document_id=$1) order by created_at desc limit 100`,
        [id ?? null],
      )
    ).rows
    if (!id) {
      check(!action)
      return { items: rows }
    }
    check(rows[0])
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
        ? (req.method === 'PUT' || req.method === 'DELETE') && match && /^[1-9]\d*$/.test(match)
        : req.method === 'POST' && !match),
  )
  const remove = req.method === 'DELETE'
  const size = remove ? 0 : Number(req.headers['content-length'])
  return admit(db, root, { key, doc: id, match, remove, size }, () => receive(req, size))
}
