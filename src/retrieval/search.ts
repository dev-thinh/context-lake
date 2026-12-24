import { randomUUID } from 'node:crypto'
import type { Sql } from '../db/transaction.ts'
import { embed } from '../enrichment/e5.ts'
import { fakeVector, type Profile } from '../enrichment/profile.ts'
import { technicalTerms } from '../chunking/publish.ts'
import { countBodyTokens } from '../chunking/tokenizer.ts'
import { snapshot } from '../graph/visibility.ts'
import { expand } from '../graph/traverse.ts'
import { fuse, type Candidate } from './fusion.ts'
import { pack, type Citation, type Row } from './citations.ts'

type Options = { personal?: boolean; profile?: Profile; graph?: boolean; offline?: boolean }
type Page = { kind?: string; source?: string; limit?: number; cursor?: string }
type Pin = { pin: string; available: boolean; missing: boolean }
const projection = 'lake.retrieval_rows($1,$2,$3,$4,$5,$6)'
function cap(n: number, max: number) {
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw Error('invalid_limit')
  return n
}

// Scoped to one authenticated request/transaction. P6 owns cross-request snapshots.
// Recheck before returning even when a caller uses READ COMMITTED.
export async function openRetrieval(db: Sql, workspace: string, options: Options = {}) {
  const { personal = false, profile, graph = false, offline = false } = options
  const ctx = [workspace, personal]
  const readPin = async () =>
    (await db.query<Pin>('select * from lake.retrieval_pin($1,$2,$3)', [...ctx, profile ?? null])).rows[0]
  const pin = await readPin()
  const expires = Date.now() + 60_000
  const checked = async <T>(value: T) => {
    if (Date.now() >= expires || (await readPin()).pin !== pin.pin) throw Error('snapshot_changed')
    return value
  }
  const empty = [...ctx, null, null, null, null]
  const cursors = new Map<string, { after: string; filter: string }>()
  async function list({ kind, source, limit = 50, cursor }: Page = {}) {
    const filter = JSON.stringify([kind, source])
    const page = cursor === undefined ? undefined : cursors.get(cursor)
    if (cursor !== undefined && page?.filter !== filter) throw Error('invalid_cursor')
    const rows = (
      await db.query<{ citation: Citation }>(
        `select citation from ${projection}
       where ($7::text is null or kind=$7) and ($8::uuid is null or source=$8)
       and ($9::uuid is null or id>$9) order by id limit $10`,
        [...empty, kind, source, page?.after, cap(limit, 100) + 1],
      )
    ).rows
    const items = rows.slice(0, limit).map((r) => r.citation)
    const next = rows.length > limit ? randomUUID() : undefined
    if (next) cursors.set(next, { filter, after: items.at(-1)!.id })
    return checked({ items, complete: !next, cursor: next })
  }
  async function inspect(ids: string[], budget = 2048) {
    cap(ids.length, 50)
    const selected = [...new Set(ids)]
    const { rows } = await db.query<Row>(
      `select citation,body from ${projection} where id=any($7::uuid[]) order by array_position($7,id)`,
      [...empty, selected],
    )
    return checked(pack(rows, budget, rows.length !== selected.length))
  }
  async function search(text: string, limit = 10) {
    cap(limit, 10)
    const query = text.trim().normalize('NFC')
    if (!query || Buffer.byteLength(query) > 4096) throw Error('invalid_query')
    const online = profile && !offline && pin.available && countBodyTokens(query) <= 416
    const vector = online ? JSON.stringify(profile==='e5-small-int8-v1'?await embed(query,'query'):fakeVector(query, profile!)) : null
    const status = !profile ? 'disabled' : !online || pin.missing ? 'unavailable' : 'ready'
    const { rows } = await db.query<Candidate>(
      `with permitted as materialized (select id,citation,document,exact,alias,lex,distance from ${projection}),
       branches as (
        (select *, 'id' method, row_number() over(order by id)::int rank from permitted where exact order by id limit 50)
        union all
        (select *, 'alias', row_number() over(order by id)::int from permitted where alias order by id limit 20)
        union all
        (select *, 'fts', row_number() over(order by lex desc,id)::int from permitted where lex>0 order by lex desc,id limit 50)
        union all
        (select *, 'vector', row_number() over(order by distance,id)::int from permitted where distance<1 order by distance,id limit 50)
       ) select citation,document,method,rank from branches order by method,rank`,
      [...ctx, query, technicalTerms(query), profile, vector],
    )
    let limited = false
    if (graph && rows.length) {
      const g = await snapshot(db, workspace, personal)
      limited = g.limited || g.gaps.length > 0
      const seeds = fuse(
        rows.filter((r) => r.method !== 'vector'),
        5,
      )
      const neighbors = new Set<string>()
      for (const seed of seeds) {
        const step = expand(g, seed.resource, { depth: 1, candidates: 100, ms: 50, personal })
        limited ||= step.status === 'limit'
        for (const edge of step.edges) {
          if (edge.from === seed.resource && neighbors.size < 20) neighbors.add(edge.to)
        }
      }
      if (neighbors.size) {
        const hits = await db.query<{ citation: Citation; document: string }>(
          `select distinct on(resource) citation,document from ${projection}
           where resource=any($7::uuid[]) order by resource,id limit 20`,
          [...empty, [...neighbors]],
        )
        hits.rows.forEach((hit, i) => rows.push({ ...hit, method: 'graph', rank: i + 1 }))
      }
    }
    return checked({ items: fuse(rows, limit), vector: status, limited })
  }
  async function similar(id: string) {
    if (!profile || offline || !pin.available) return []
    const { rows } = await db.query<{ origin: Citation; target: Citation; score: number }>(
      'select * from lake.similar_occurrences($1,$2,$3,$4)',
      [...ctx, profile, id],
    )
    return checked(rows.map((row) => ({ ...row, profile, relation: 'similar_to' as const })))
  }
  return { search, list, inspect, similar }
}
