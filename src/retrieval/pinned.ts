import { loadScopes, eligible, type ScopeIndex, type Validity } from '../documents/validity.ts'
import type { Sql } from '../db/transaction.ts'
import type { Snapshot } from '../context/resolve.ts'
import { embed, semanticEnabled } from '../enrichment/e5.ts'
import { countBodyTokens, e5Ids } from '../chunking/tokenizer.ts'
import { createHash, randomUUID } from 'node:crypto'
import { reserve, settle } from '../usage/ledger.ts'
import { technicalTerms } from '../chunking/publish.ts'
import type { Node } from '../graph/visibility.ts'
import { fuse, type Candidate } from './fusion.ts'
import type { Row } from './citations.ts'

type Filters = { source_ids?: string[]; kinds?: string[]; tags?: string[] }
export type Hit = { node: Node; row?: Row; match?: string; validity?: Validity }

// Recomputed per page and included in the signed cursor. Model availability,
// budget and ANN ordering can change independently of the publication pin.
export function rankingKey(hits: Hit[], limited: boolean) {
  const hash = createHash('sha256').update(String(limited))
  for (const { node, row, match, validity } of hits)
    hash.update(JSON.stringify([node.id, node.version, match, row?.citation.id, validity?.status]))
  return hash.digest('base64url')
}

export async function excerpts(db: Sql, snapshot: Snapshot, ids: string[], limit = 1) {
  const hits = new Map<string, Row[]>()
  if (!ids.length) return hits
  const { rows } = await db.query<Row>(
    `select citation,body from (
   select citation,body,row_number() over(partition by resource order by
     case field when 'body' then 0 when 'script' then 1 else 2 end,field,(citation->>'start')::int,id) rn
   from lake.context_rows($1,$2,null,null,$3,null,null)
 ) permitted where rn<=$4 order by rn`,
    [snapshot.workspace_id, JSON.stringify(snapshot.sources), ids, limit],
  )
  for (const row of rows) hits.set(row.citation.resource, [...(hits.get(row.citation.resource) ?? []), row])
  return hits
}

// Local E5 is optional. An exhausted budget or a concurrent meter update
// must not invalidate the lexical branches in the same snapshot.
async function queryVector(db: Sql, query: string) {
  const amount = e5Ids(query, 'query').length
  const key = 'query:' + randomUUID()
  await db.query('savepoint optional_model')
  try {
    const actor = (await db.query<{ id: string }>("select current_setting('lake.actor_id') id")).rows[0].id
    await reserve(db, { key, actor, unit: 'tokens', amount, input: 'e5-small-int8-v1' })
    const vector = await embed(query, 'query').catch(() => null)
    await settle(db, key, amount)
    await db.query('release savepoint optional_model')
    return vector ? JSON.stringify(vector) : null
  } catch (error) {
    await db.query('rollback to savepoint optional_model')
    await db.query('release savepoint optional_model')
    if (
      (error as { code?: string }).code === '40001' ||
      (error instanceof Error && error.message === 'QUOTA_EXCEEDED')
    )
      return null
    throw error
  }
}

// Resolve external keys through the pinned projection, never the unfiltered resource table.
export async function systemIds(db: Sql, snapshot: Snapshot, keys: string[]) {
  const { rows } = await db.query<{ key: string; id: string }>(
    `select k.key,min(r.resource::text) id from unnest($3::text[]) k(key)
      cross join lateral lake.context_rows($1,$2,k.key,k.key,null,null,null) r
      where r.exact and r.field='sys_id' and r.body=k.key
      group by k.key having count(distinct r.resource)=1`,
    [snapshot.workspace_id, JSON.stringify(snapshot.sources), keys],
  )
  return new Map(rows.map(r => [r.key, r.id]))
}

export function matchPriority({ node, match }: Hit, normalized: string) {
  if (node.id === normalized || match?.split('+').includes('id')) return 6
  const name = node.label?.normalize('NFC').toLowerCase() ?? ''
  if (name === normalized) return node.kind === 'table' || node.kind === 'field' ? 5 : 4
  if (match?.split('+').includes('alias')) return 3
  if (node.kind === 'field' && name.endsWith('.' + normalized)) return 2
  if (name.startsWith(normalized)) return 1
  return 0
}

export async function search(
  db: Sql,
  snapshot: Snapshot,
  body: Record<string, unknown>,
  scopes: ScopeIndex = new Map(),
) {
  const filters = (body.filters ?? {}) as Filters
  const sources = snapshot.sources.filter(
    (s) => !filters.source_ids || filters.source_ids.includes(s.source_id),
  )
  const term = (body.query as string | undefined)?.trim().normalize('NFC')
  const query = term && /^[a-f0-9]{32}$/i.test(term) ? term.toLowerCase() : term
  if (query !== undefined && (!query || Buffer.byteLength(query) > 4096 || query.includes('\0')))
    throw Error('INVALID_REQUEST')
  if (body.mode === 'ranked' && !query) throw Error('INVALID_REQUEST')
  if (!sources.length) return { hits: [], limited: false }
  const pins = JSON.stringify(sources)
  const tags = filters.tags?.length ? filters.tags : null
  const resourceId = query && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(query)
  if (query && /^[a-f0-9]{32}$/.test(query) && body.mode === 'ranked' && !tags) {
    const id = (await systemIds(db, { ...snapshot, sources }, [query])).get(query)
    if (id) {
      const { rows } = await db.query<{ item: Node }>(
        `select item from lake.context_lookup($1,$2,$3) where ($4::text[] is null or item->>'kind'=any($4))`,
        [snapshot.workspace_id, pins, [id], filters.kinds],
      )
      if (rows.length) return { hits: rows.map(({ item }) => ({ node: item, match: 'id' })), limited: false }
    }
  }
  if (resourceId && body.mode === 'ranked' && !tags) {
    const { rows } = await db.query<{ item: Node }>(
      `select item from lake.context_lookup($1,$2,array[lower($3)])
       where item->>'id'=lower($3) and ($4::text[] is null or item->>'kind'=any($4))`,
      [snapshot.workspace_id, pins, query, filters.kinds],
    )
    if (rows.length) return { hits: rows.map(({ item }) => ({ node: item, match: 'id' })), limited: false }
  }
  // Lexical candidates are also the intent probe. Avoid both the model and
  // the vector eligibility scan for ID, alias and metadata lookups.
  const { rows } = await db.query<Candidate & Row & { named: boolean; limited?: boolean }>(
    `with permitted as materialized (
       select id,citation,document,body,exact,alias,lex,
         field in ('name','title','label','heading','element','sys_id') and lower(body)=lower($3) named
       from lake.context_rows($1,$2,$3,$4,null,$5,$6)
       where exact or alias or lex>0 or $3 is null
     ), branches as (
       select *, 'id' method,row_number() over(order by named desc nulls last,id)::int rank
       from permitted where exact
       union all
       select *, 'alias',row_number() over(order by id)::int from permitted where alias
       union all
       select *, 'fts',row_number() over(order by lex desc,id)::int from permitted where lex>0 or $3 is null
     ) select citation,document,case when $7 then '' else body end body,method,rank,named,
       strpos(lower(body),lower($3))>0 phrase
       from branches where rank <= 5001 order by method,rank`,
    [snapshot.workspace_id, pins, query, query ? technicalTerms(query) : null,
      filters.kinds, tags, !!body.metadata_only],
  )
  if (
    query && body.mode === 'ranked' && !body.metadata_only &&
    !resourceId && !/^[a-f0-9]{32}$/i.test(query) &&
    !rows.some(r => r.method === 'id' || r.method === 'alias' || r.named) &&
    sources.some(s => Number(s.enrichment_revision) > 0) &&
    semanticEnabled() && countBodyTokens(query) <= 416
  ) {
    const changed = await db.query(
      `select from jsonb_to_recordset($1::jsonb) p(source_id uuid,epoch bigint,enrichment_revision bigint)
       left join lake.enrichment e using(source_id,epoch)
       where coalesce(e.enrichment_revision,0)<>p.enrichment_revision limit 1`,
      [pins],
    )
    const vector = changed.rows.length ? null : await queryVector(db, query)
    if (vector) {
      const semantic = await db.query<(typeof rows)[number]>(
        `select citation,document,body,'vector' method,false named,limited,
          row_number() over(order by distance,hit)::int rank
         from lake.context_semantic_rows($1,$2,$3,$4,$5::public.vector)
         where distance<1 order by distance,hit`,
        [snapshot.workspace_id, pins, filters.kinds, tags, vector],
      )
      rows.push(...semantic.rows)
    }
  }
  const limited = rows.some(r => r.rank > 5000 || r.limited)
  // Exclude inactive sections before fusion so they cannot consume all three
  // slots of a document and crowd out its current revision.
  const indexed = new Set<string>()
  if (body.mode === 'ranked' && query) {
    for (const { citation } of rows) {
      if (citation.locator.startsWith('document/')) indexed.add(citation.source)
    }
    await loadScopes(db, snapshot, indexed, scopes)
  }
  const candidates = rows.filter(r => {
    const scope = scopes.get(r.citation.resource)
    return r.rank <= 5000 && (!scope || eligible(scope.validity, query ?? ''))
  })
  const byId = new Map(rows.map((r) => [r.citation.id, r]))
  const ranked =
    body.mode === 'ranked'
      ? fuse(candidates, candidates.length)
      : candidates.map((r) => ({ ...r.citation, methods: [r.method] }))
  const { rows: found } = await db.query<{ item: Node }>(
    `select item from lake.search_items($1,$2,$4::text[],$5::text)
      where ($3::text[] is null or item->>'kind'=any($3))
      and (item->>'id'=any($4::text[]) or item->>'id'=$5
           or strpos(lower(item->>'label'),lower($5))>0)
      order by (item->>'id'=any($4::text[])) desc,
        (item->>'id'=$5) desc,(lower(item->>'label')=lower($5)) desc nulls last,item->>'id'
      limit 20001`,
    [snapshot.workspace_id, JSON.stringify(sources), filters.kinds,
      ranked.map(hit => hit.resource), filters.tags?.length ? null : query],
  )
  const visible = found.slice(0, 20000).map(r => r.item)
  const nodes = new Map(visible.map(n => [n.id, n]))
  const result = new Map<string, Hit>()
  for (const hit of ranked) {
    const node = nodes.get(hit.resource)
    if (node && !result.has(node.id))
      result.set(node.id, { node, row: byId.get(hit.id), match: hit.methods.join('+') })
  }
  if (query && !filters.tags?.length) {
    for (const node of visible) {
      if (result.has(node.id)) continue
      if (node.id === query || node.label?.toLowerCase().includes(query.toLowerCase()))
        result.set(node.id, { node, match: node.id === query ? 'id' : 'name' })
    }
  }
  if (body.mode === 'ranked' && query) {
    const sections = [...result.values()].filter(h => h.node.kind === 'section')
    await loadScopes(db, snapshot, new Set(sections.map(h => h.node.source).filter(id => !indexed.has(id))), scopes)
    for (const hit of sections) {
      const scope = scopes.get(hit.node.id)
      if (!scope) continue
      if (!eligible(scope.validity, query)) {
        result.delete(hit.node.id)
        continue
      }
      hit.validity = scope.validity
      if (scope.heading && scope.heading !== hit.node.label) {
        hit.node = {...hit.node, label:scope.heading}
        if (hit.row?.citation.field === 'heading') hit.row = undefined
      }
    }
  }
  const normalized = query?.toLowerCase() ?? ''
  const hits = body.mode === 'ranked'
    ? [...result.values()].sort((a, b) => matchPriority(b, normalized) - matchPriority(a, normalized))
    : [...result.values()].sort((a, b) => a.node.id.localeCompare(b.node.id))
  // Fusion also diversifies documents. Do not report completion if that cap
  // suppressed a distinct resource, even if every SQL branch fit its budget.
  return { hits, limited: limited || found.length > 20000 ||
    candidates.some(r => !result.has(r.citation.resource)) }
}
