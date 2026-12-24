import { loadScopes, eligible, type ScopeIndex, type Validity } from '../documents/validity.ts'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { countBodyTokens } from '../chunking/tokenizer.ts'
import type { Sql } from '../db/transaction.ts'
import type { Snapshot } from './resolve.ts'
import { excerpts, search, type Hit } from '../retrieval/pinned.ts'
import type { Node } from '../graph/visibility.ts'
import { neighborhood } from '../retrieval/browse.ts'
import { fieldIntent, fieldRuleHits } from './fieldImpact.ts'

type Request = { question: string; resource_ids?: string[]; relations?: string[]; max_tokens?: number }
type Passage = { id: string; source_id: string; name: string; kind: string; version: string
  locator: string; observed_at: string; excerpt: string; match: string; validity?: Validity }

// Bind the entire ordered list, not just individual quotes. Removing conflicting
// evidence or swapping citation indices invalidates the ticket.
function ticket(pin: Snapshot, question: string, texts: string[]) {
  return createHmac('sha256', pin.signing_key)
    .update(JSON.stringify(['context-evidence-v1', pin.snapshot_id, question, texts])).digest('base64url')
}

export function verifyPassages(pin: Snapshot, input: { question: string; passages: string[]; ticket?: string }) {
  const expected = Buffer.from(ticket(pin, input.question, input.passages))
  const actual = Buffer.from(input.ticket ?? '')
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw Error('INVALID_REQUEST')
}

const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
const kinds = new Map([
  ['business rule', 'business_rule'], ['business rules', 'business_rule'], ['quy tac nghiep vu', 'business_rule'],
  ['bang', 'table'], ['tables', 'table'], ['truong', 'field'], ['fields', 'field'],
  ['tai lieu', 'document'], ['documents', 'document'], ['script include', 'script_include'],
  ['client script', 'client_script'], ['acl', 'acl'],
])
export function reviewIntent(question: string) {
  return /\b(?:co nen|toi dinh|toi muon|de xuat|trien khai|tu dong|cai thien|rui ro|khuyen nghi|should|recommend\w*|risks?|plan to)\b/.test(normalize(question))
}

export function countIntent(question: string) {
  // Match the complete question. Never silently drop a table or source qualifier.
  const clean = normalize(question).trim().replace(/[?.!]+$/, '').trim().replace(/\s+/g, ' ')
  const m = /^(?:(?:co |tong cong co )?bao nhieu|how many|dem|so luong) (active )?(.+?)( dang bat| dang hoat dong| active)?$/.exec(clean)
  const kind = m && kinds.get(m[2])
  return kind && m ? { kind, active: !!(m[1] || m[3]) } : undefined
}

const terms = (s: string) => new Set(normalize(s).match(/[\p{L}\p{N}_]+/gu)?.filter(
  t => !['nao','cua','nhung','cac','gi','the','cho','co','nay','la','trong','what','is','a'].includes(t)))
const split = new Intl.Segmenter('vi', { granularity: 'sentence' })

// Follow a short named reference (e.g. an uppercase label in a lookup table)
// only inside the same authorized document and pinned revision.
export function referenceLabels(text: string) {
  return [...new Set(text.match(/(?<![\p{L}\p{N}])\p{Lu}{2,}(?:[ \t]+\p{Lu}{2,}){1,3}(?![\p{L}\p{N}])/gu))]
    .filter(label => label.length <= 64).slice(0, 2)
}

export async function evidence(db: Sql, pin: Snapshot, input: Request) {
  const { question, resource_ids: roots, relations } = input
  if (!question.trim() || question.includes('\0') || (relations && !roots)) throw Error('INVALID_REQUEST')
  const budget = input.max_tokens ?? 2400
  const items: Passage[] = []
  const args = [pin.workspace_id, JSON.stringify(pin.sources)]
  const partial = pin.sources.some(s => s.coverage !== 'complete')
  let limited = false
  const result = (extra: object = {}) => ({
    snapshot_id: pin.snapshot_id, warnings: pin.warnings, items, truncated: partial || limited,
    stop_reason: limited ? 'visit_limit' : partial ? 'partial_coverage' : 'complete', ...extra,
  })
  const fits = (v: object) => countBodyTokens(JSON.stringify(v)) <= budget
  function finish<T extends object>(v: T) {
    if (!fits(v)) throw Error('INVALID_REQUEST')
    return v
  }
  const intent = !roots && countIntent(question)
  if (intent) {
    const { rows: [row] } = await db.query<{ count: number; unknown: number }>(
      "select count(*) filter(where not $4 or (item->>'active')::boolean)::int count," +
      "count(*) filter(where $4 and item->>'active' is null)::int unknown " +
      "from lake.context_items($1,$2) where item->>'kind'=$3", [...args, intent.kind, intent.active])
    return finish(result({ aggregate: { ...intent, ...row } }))
  }

  const scopes: ScopeIndex = new Map()
  let hits: Hit[]
  const impact = !roots && fieldIntent(question)
  const review = impact && reviewIntent(question)
  if (impact) {
    const related = await fieldRuleHits(db, pin, impact)
    limited = related.length > 12
    hits = related.slice(0, 12)
    if (review) {
      const filters = { kinds: ['section'] }
      const docs = await search(db, pin, { mode: 'ranked', query: question, filters }, scopes)
      // Reuse vocabulary from visible headings to translate a technical field
      // into a shorter search, without a per-field synonym dictionary.
      const vocabulary = new Set(question.toLowerCase().match(/[\p{L}\p{N}]+/gu))
      const headings = [...scopes.values()].filter(s => eligible(s.validity, question))
      const terms = headings.flatMap(s => s.heading.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      const focus = terms.filter(t => vocabulary.has(t)).sort((a,b) => b.length-a.length)[0]
      const query = [(impact.fields ?? [impact.field]).join(' ').replaceAll('_',' '), focus].filter(Boolean).join(' ')
      const focused = await search(db, pin, { mode: 'ranked', query, filters }, scopes)
      limited ||= docs.limited || focused.limited
      const merged = new Map([...focused.hits, ...docs.hits].map(h => [h.node.id,h]))
      limited ||= merged.size > 12
      hits.push(...[...merged.values()].slice(0,12))
    }
  } else if (roots) {
    if (relations) {
      const g = await neighborhood(db, pin, { root_ids: roots, relations, limit_edges: 32 }, 0)
      if (g.limited) return finish(result({ truncated: true, stop_reason: 'visit_limit' }))
      limited = g.edges.length > 32 || !!g.gaps.length
      const ids = new Set([...roots, ...g.edges.slice(0, 32).flatMap(e => [e.from,e.to])])
      hits = g.nodes.filter(n => ids.has(n.id)).map(node => ({ node, match: roots.includes(node.id) ? 'selected' : 'neighbor' }))
    } else {
      const { rows } = await db.query<{ item: Node }>(
        "select item from lake.context_lookup($1,$2,$3)", [...args, roots])
      hits = rows.map(r => ({ node: r.item, match: 'selected' }))
    }
    if (roots.some(id => !hits.some(h => h.node.id === id))) throw Error('NOT_FOUND')
    // A document is a virtual root. Its proof belongs to the visible section
    // version, not to the root's numeric publication revision.
    const documents = hits.filter(h => h.node.kind === 'document' && roots.includes(h.node.id))
    if (documents.length) {
      const { rows } = await db.query<{ item: Node }>(
        `select item from lake.context_items($1,$2)
         where item->>'source'=any($3::text[]) and item->>'kind'<>'document'
         order by (strpos(lower(item->>'label'),lower($4))>0) desc nulls last,item->>'id' limit 33`,
        [...args, documents.map(d => d.node.source), question])
      if (rows.length > 32) limited = true
      hits.push(...rows.slice(0,32).map(({item}) => ({ node: item, match: 'section' })))
    }
    hits.sort((a,b) => Number(b.match === 'selected') - Number(a.match === 'selected') ||
      a.node.id.localeCompare(b.node.id))
  } else {
    const ranked = await search(db, pin, { mode: 'ranked', query: question }, scopes)
    limited = ranked.limited || ranked.hits.length > 12
    hits = ranked.hits.slice(0, 12)
  }

  if (roots) await loadScopes(db,pin,new Set(hits.filter(h => h.node.kind === 'section').map(h => h.node.source)),scopes)
  const perNode = roots || impact ? 20 : 4
  const rows = await excerpts(db, pin, hits.map(h => h.node.id), perNode + 1)
  const query = terms(question)
  const fields = impact ? impact.fields ?? [impact.field] : []
  for (const field of fields) query.add(field)
  const durations = normalize(question).match(/\b\d+ (?:phut|gio|ngay|minutes?|hours?|days?)\b/g) ?? []
  const seen = new Set<string>()
  const candidates: { item: Passage; score: number }[] = []
  const overlap = (text: string) => [...terms(text)].reduce((n, t) => n + Number(query.has(t)), 0)
  for (const [rank, hit] of hits.entries()) {
    const n = hit.node
    const scope = scopes.get(n.id)
    if (scope && !eligible(scope.validity,question)) continue
    const found = rows.get(n.id) ?? []
    if (found.length > perNode) limited = true
    const selected = found.slice(0, perNode)
    for (const row of hit.row ? [hit.row, ...selected] : selected) {
      const c = row.citation
      if (c.version !== n.version || c.source !== n.source || !row.body.trim()) continue
      // The parent heading is already rendered in the section name.
      if (n.kind === 'section' && c.field === 'heading' && selected.some(r => r.citation.field === 'body')) continue
      let excerpt = row.body
      if (impact && n.kind !== 'section') {
        if (!['script','condition','filter_condition','template'].includes(c.field)) continue
        const index = excerpt.toLowerCase().search(new RegExp('\\b(?:' + fields.join('|') + ')' +
          '(?=\\b|VALCHANGES|ISEMPTY|ISNOTEMPTY|CHANGESFROM|CHANGESTO)', 'i'))
        if (index < 0) continue
        if (excerpt.length > 1200) {
          const start = Math.max(0, Math.min(index - 260, excerpt.length - 1200))
          excerpt = excerpt.slice(start, start + 1200)
          limited = true
        }
      }
      if (excerpt.length > 1200) {
        const best = Array.from(split.segment(excerpt), s => s.segment.trim())
          .filter(s => s && s.length <= 1200).sort((a,b) => overlap(b) - overlap(a))[0]
        limited = true
        if (!best) continue
        excerpt = best
      }
      const key = JSON.stringify([n.id, excerpt.trim()])
      if (seen.has(key)) continue
      seen.add(key)
      const item = { id: n.id, source_id: n.source, name: scope?.heading || n.label || n.kind, kind: n.kind,
        ...(scope && { validity: scope.validity }),
        version: n.version, locator: c.locator, observed_at: c.observedAt, excerpt, match: hit.match ?? 'source' }
      candidates.push({ item, score: (review && n.kind === 'section'
        ? 10 / (1 + rank - hits.findIndex(h => h.node.kind === 'section')) + Math.log1p(overlap(excerpt))
        : overlap(excerpt)) + (scope?.validity.status === 'current' ? 0.75 : 0) +
        (review && durations.some(d => normalize(excerpt).includes(d)) ? 12 : 0) + (row === hit.row ? 1 : 0) +
        (c.field === 'body' ? 0.5 : 0) + 1 / (rank + 1) })
    }
  }
  if (!roots && (!impact || review)) {
    const best = candidates.filter(c => c.item.kind === 'section' && overlap(c.item.excerpt) > 0)
      .sort((a,b) => b.score - a.score)[0]
    const labels = best ? referenceLabels(best.item.excerpt) : []
    if (labels.length) {
      const source = best.item.source_id
      const pins = JSON.stringify(pin.sources.filter(s => s.source_id === source))
      const related = await db.query<{ item: Node; body: string; citation: import('../retrieval/citations.ts').Citation }>(
        `with refs as (
           select resource, body, citation from lake.context_rows($1,$2,null,null,null,null,null)
           where field='body' and resource<>$3 and exists (
             select from unnest($4::text[]) label where strpos(body,label)>0)
           order by resource, id limit 4
         )
         select item, body, citation from refs join lake.context_lookup($1,$2,array(select resource::text from refs))
           on item->>'id'=resource::text where item->>'kind'='section' order by citation->>'locator'`,
        [pin.workspace_id, pins, best.item.id, labels])
      if (related.rows.length > 3) limited = true
      for (const { item: n, citation: c, body } of related.rows.slice(0, 3)) {
        if (c.source !== source || n.source !== source || n.version !== c.version || body.length > 1200) continue
        const scope = scopes.get(n.id)
        if (!scope || !eligible(scope.validity,question)) continue
        const found = candidates.find(p => p.item.id === n.id && p.item.excerpt === body)
        const score = best.score - 0.1
        if (found) found.score = Math.max(found.score, score)
        else candidates.push({ score, item: { id: n.id, source_id: source, name: scope.heading || n.label || n.kind, validity:scope.validity,
          kind: n.kind, version: n.version, locator: c.locator, observed_at: c.observedAt,
          excerpt: body, match: 'reference' } })
      }
    }
  }
  // Reserve space for a rule alongside the strongest section and its references.
  if (review) {
    for (const kind of ['section', 'business_rule']) {
      const top = candidates.filter(c => c.item.kind === kind).sort((a,b) => b.score - a.score)[0]
      if (top) top.score += 100
    }
  }
  const packed = () => result({ ticket: ticket(pin, question, items.map(i => i.excerpt)) })
  let tokenLimit = false
  const included = new Set<string>()
  while (candidates.length && items.length < 4) {
    const value = (p: typeof candidates[number]) => p.score - Number(included.has(p.item.id)) * (impact ? 1000 : 0.75)
    candidates.sort((a,b) => value(b) - value(a))
    const { item } = candidates.shift()!
    items.push(item)
    if (!fits(packed())) {
      items.pop()
      tokenLimit = true
    } else included.add(item.id)
  }
  if (candidates.length) limited = true
  const data = packed()
  if (tokenLimit) Object.assign(data, { truncated: true, stop_reason: 'token_limit' })
  return finish(data)
}
