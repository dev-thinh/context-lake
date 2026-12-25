import type { Sql, Principal } from '../db/transaction.ts'
import { countBodyTokens } from '../chunking/tokenizer.ts'
import { loadSnapshot, resolve } from '../context/resolve.ts'
import { pagination } from '../context/cursor.ts'
import { parseGraph, type GraphRow, type Node, type Edge } from '../graph/visibility.ts'
import type { Row } from './citations.ts'
import { search, excerpts, rankingKey, systemIds } from './pinned.ts'
import { traverse } from './neighbors.ts'
import { analyzeTable } from './tableAnalysis.ts'
import { developer, impact } from '../context/developer.ts'
import { compose } from '../context/compose.ts'
import { evidence } from '../context/evidence.ts'
import { groupedOverview, listPage, neighborhood, reachable, overview, tableRules } from './browse.ts'

type Args = Record<string, unknown>
// Probe exponentially, then bisect. Tokenization depends on JSON boundaries,
// so always measure the actual envelope including the signed cursor.
export function fittingPrefix(size: number, fits: (length: number) => boolean) {
  let low = 0
  let high = Math.min(4, size)
  while (high && fits(high)) {
    if (high === size) return size
    low = high
    high = Math.min(size, high * 2)
  }
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2)
    if (fits(mid)) low = mid
    else high = mid
  }
  return low
}
export function proofRow(
  rows: Row[],
  owner: Node,
  p: Pick<Edge['evidence'][number], 'version' | 'locator'>,
  method: string,
) {
  if (owner.version !== p.version) return
  const available = rows.filter(
    ({ citation: c }) => c.source === owner.source && c.version === p.version && c.resource === owner.id,
  )
  const field = p.locator.split('#')[1]?.split('@')[0]
  const range = /@(\d+)-(\d+)$/.exec(p.locator)
  const line = method === 'markdown' && /#L(\d+):(\d+)$/.exec(p.locator)
  let row = available.find(({ citation: c }) => c.locator === p.locator)
  if (!row && line) {
    const body = available
      .filter((r) => r.citation.field === 'body')
      .sort((a, b) => a.citation.start - b.citation.start)
    const start = /#L(\d+)-L\d+/.exec(body[0]?.citation.locator ?? '')
    let text = ''
    for (const chunk of body) {
      if (chunk.citation.start > text.length) break
      text += chunk.body.slice(text.length - chunk.citation.start)
    }
    const lines = text.split('\n')
    const index = Number(line[1]) - Number(start?.[1])
    if (lines[index] !== undefined) {
      const pos = lines.slice(0, index).reduce((sum, s) => sum + s.length + 1, 0) + Number(line[2]) - 1
      row = body.find((r) => r.citation.start <= pos && pos < r.citation.end)
    }
  } else if (!row) {
    row = available.find(
      ({ citation: c }) =>
        field === c.field &&
        (range ? c.start <= Number(range[1]) && c.end >= Number(range[2]) : c.start === 0),
    )
  }
  return row
}
function snippet(row?: Row) {
  if (!row) return {}
  return { locator: row.citation.locator, observed_at: row.citation.observedAt, excerpt: row.body }
}
function render(n: Node, rows: Row[] = [], match?: string) {
  const evidence = rows
    .slice(1)
    .map((row) => ({ resource_id: n.id, source_id: n.source, version: n.version, ...snippet(row) }))
  return {
    id: n.id,
    source_id: n.source,
    kind: n.kind,
    active: n.active ?? null,
    name: n.label || n.kind,
    version: n.version,
    ...(n.observedAt ? { observed_at: n.observedAt } : {}),
    ...snippet(rows[0]),
    ...(match ? { match } : {}),
    ...(evidence.length ? { evidence } : {}),
  }
}
function offset(ids: string[], after?: string) {
  if (!after) return 0
  const next = ids.indexOf(after) + 1
  if (!next) throw Error('SNAPSHOT_INVALIDATED')
  return next
}

// The caller validates the OpenAPI body and supplies one authenticated,
// primary, repeatable-read transaction for the entire REST or MCP request.
export async function query(
  db: Sql,
  actor: Principal & { admin: boolean },
  path: string,
  body: Args,
): Promise<unknown> {
  if (path === '/contexts/resolve') return resolve(db, actor, body as Parameters<typeof resolve>[2])
  if (path === '/developer-context') return developer(db, actor, body)
  const snapshot = await loadSnapshot(db, actor, String(body.snapshot_id))
  const { snapshot_id, warnings, sources } = snapshot
  if (path === '/evidence') return evidence(db, snapshot, body as Parameters<typeof evidence>[2])
  if (path === '/graph/rules') return tableRules(db, snapshot, body)
  if (path === '/graph/analyze')
    return analyzeTable(
      db,
      snapshot,
      body,
      body.compare_snapshot_id ? await loadSnapshot(db, actor, String(body.compare_snapshot_id)) : undefined,
    )
  if (path === '/contexts/compose') {
    const budget = Number(body.max_tokens ?? 2000)
    const shared = (await query(db, actor, '/inspect', {
      snapshot_id,
      resource_ids: [body.resource_id],
      max_tokens: Math.max(1, budget - 48),
    })) as { nodes: { id: string }[] }
    if (!shared.nodes.length) throw Error('INVALID_REQUEST')
    return compose(db, snapshot, String(body.resource_id), shared, budget)
  }
  const inspect = path === '/inspect'
  if (inspect && Array.isArray(body.resource_ids)) {
    const ids = (body.resource_ids as string[]).map(id => id.trim().toLowerCase())
    const external = [...new Set(ids.filter(id => /^[a-f0-9]{32}$/.test(id)))]
    const resolved = external.length ? await systemIds(db, snapshot, external) : new Map<string, string>()
    body = { ...body, resource_ids: ids.map(id => resolved.get(id) ?? id) }
  }
  const { after, sign } = pagination(snapshot, path, body)
  const direct = path === '/graph/expand' && Number(body.depth ?? 1) === 1
  const skip = direct && after ? Number(after) : 0
  if (!Number.isSafeInteger(skip) || skip < 0) throw Error('INVALID_REQUEST')
  const listing =
    path === '/search' &&
    body.mode === 'list' &&
    !body.query &&
    !(body.filters as { tags?: string[] })?.tags?.length
  const graph =
    path === '/overview' || path === '/search'
      ? parseGraph([])
      : direct || (path === '/inspect' && body.edge_ids && body.endpoints)
        ? await neighborhood(db, snapshot, body, skip)
        : path !== '/inspect'
          ? await reachable(db, snapshot, path, body)
          : parseGraph(
              (
                await db.query<GraphRow>(
                  path === '/inspect' && !body.edge_ids
                    ? 'select item from lake.context_lookup($1,$2,$3)'
                    : 'select item from lake.context_graph($1,$2) limit 20001',
                  path === '/inspect' && !body.edge_ids
                    ? [snapshot.workspace_id, JSON.stringify(sources), body.resource_ids]
                    : [snapshot.workspace_id, JSON.stringify(sources)],
                )
              ).rows,
            )
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]))
  function get(id: string) {
    const n = nodes.get(id)
    if (!n) throw Error('NOT_FOUND')
    return n
  }
  const budget = Number(body.max_tokens ?? 2000)
  const fits = (r: unknown) => countBodyTokens(JSON.stringify(r)) <= budget
  const partial = sources.some((s) => s.coverage !== 'complete')
  const assessment =
    path === '/impact'
      ? await impact(
          db,
          graph.limited || partial || warnings.length > 0 ? undefined : get(String(body.resource_id)),
          body.change_type,
        )
      : undefined
  function info(reason = 'complete', cursor: string | null = null) {
    if (reason === 'complete' && partial) reason = 'partial_coverage'
    return {
      snapshot_id,
      ...(assessment ? { assessment } : {}),
      warnings,
      truncated: reason !== 'complete',
      stop_reason: reason,
      next_cursor: cursor,
    }
  }
  function finish(result: unknown) {
    if (!fits(result)) throw Error('INVALID_REQUEST')
    return result
  }
  if (graph.limited)
    return finish({
      ...info('visit_limit'),
      ...(['/overview', '/search'].includes(path) ? { items: [] } : { nodes: [], edges: [] }),
    })
  if (path === '/overview') {
    const filter = body.source_ids as string[] | undefined
    // The session monitor only needs live snapshot validation and warnings.
    if (filter?.length === 0) return finish({ ...info(), items: [] })
    const counts = await (body.group_relations ? groupedOverview : overview)(db, snapshot)
    const items = []
    for (const { source_id, coverage } of sources) {
      if (filter && !filter.includes(source_id)) continue
      const selected = counts.get(source_id)
      const item = {
        source_id,
        coverage,
        kinds: selected?.kinds ?? [],
        count: selected?.count ?? 0,
        ...(selected && 'totals' in selected && 'links' in selected
          ? { totals: selected.totals, links: selected.links }
          : {}),
      }
      if (!fits({ ...info('token_limit'), items: [...items, item] }))
        return finish({ ...info('token_limit'), items })
      items.push(item)
    }
    return finish({ ...info(), items })
  }
  if (path === '/search') {
    const { hits, limited }: { hits: import('./pinned.ts').Hit[]; limited: boolean } = listing
      ? {
          hits: (await listPage(db, snapshot, body, after)).map((node) => ({ node, match: 'list' })),
          limited: false,
        }
      : await search(db, snapshot, body)
    const key = body.mode === 'ranked' ? rankingKey(hits, limited) : ''
    if (after && !after.startsWith(key)) throw Error('SNAPSHOT_INVALIDATED')
    const start = listing
      ? 0
      : offset(
          hits.map((h) => h.node.id),
          after?.slice(key.length),
        )
    const page = hits.slice(start, start + Number(body.limit ?? 20))
    const rows = body.metadata_only
      ? new Map<string, Row[]>()
      : await excerpts(
          db,
          snapshot,
          page.filter((h) => !h.row).map((h) => h.node.id),
        )
    const items = page.map((hit) => {
      const row = body.metadata_only ? undefined : (hit.row ?? rows.get(hit.node.id)?.[0])
      return {
        ...render(hit.node, row ? [row] : [], hit.match),
        ...(hit.validity && { validity: hit.validity }),
      }
    })
    function result(length: number) {
      const more = start + length < hits.length
      const reason =
        length < items.length ? 'token_limit' : more ? 'node_limit' : limited ? 'visit_limit' : 'complete'
      return {
        ...info(reason, more && length ? sign(key + items[length - 1].id) : null),
        items: items.slice(0, length),
      }
    }
    return finish(result(fittingPrefix(items.length, (n) => fits(result(n)))))
  }
  const isPath = path === '/graph/path'
  if (!inspect && !isPath && path !== '/graph/expand' && path !== '/impact') throw Error('NOT_FOUND')
  const requested = [
    ...new Set(
      (body.resource_ids ??
        body.root_ids ??
        (inspect ? [] : isPath ? [body.from_id, body.to_id] : [body.resource_id])) as string[],
    ),
  ]
  const tolerant = inspect && body.allow_partial === true
  const roots = tolerant ? requested.filter(id => nodes.has(id)) : requested
  roots.forEach(get)
  const edgeIds = body.edge_ids as string[] | undefined
  const walk = direct
    ? { ids: roots, edges: graph.edges, reason: 'depth' in graph && graph.depth ? 'depth' : 'complete' }
    : inspect
      ? { ids: roots, edges: graph.edges.filter((e) => edgeIds?.includes(e.id)), reason: 'complete' }
      : traverse(graph, path, body, isPath ? roots.slice(0, 1) : roots)
  if (roots.length !== requested.length || (edgeIds && walk.edges.length !== new Set(edgeIds).size)) {
    if (!tolerant) throw Error('NOT_FOUND')
    walk.reason = 'partial_coverage'
    if (warnings.length < 100) warnings.push({
      code: 'UNRESOLVED_IDS',
      message: 'Use node IDs from lake_search or edge IDs and endpoints from lake_expand in this snapshot.',
    })
  }
  if (!inspect && graph.gaps.length && walk.reason === 'complete' && !(isPath && walk.ids.length))
    walk.reason = 'partial_coverage'
  const start = direct
    ? 0
    : offset(
        walk.edges.map((e) => e.id),
        after,
      )
  const selected = new Map<string, ReturnType<typeof render>>()
  const limitNodes = Number(body.limit_nodes ?? 100)
  const limitEdges = Number(body.limit_edges ?? 200)
  const rows = inspect
    ? await excerpts(
        db,
        snapshot,
        [
          ...new Set([
            ...roots,
            ...walk.edges.flatMap((e) => [e.from, e.to, ...e.evidence.map((p) => p.owner)]),
          ]),
        ],
        21,
      )
    : new Map<string, Row[]>()
  function edge(e: Edge) {
    const evidence = e.evidence.slice(0, 100).map((p) => {
      const owner = get(p.owner)
      const row = proofRow(rows.get(p.owner) ?? [], owner, p, e.method)
      return {
        resource_id: p.owner,
        source_id: owner.source,
        version: p.version,
        locator: p.locator,
        ...(owner.observedAt ? { observed_at: owner.observedAt } : {}),
        ...(row ? { excerpt: row.body } : {}),
      }
    })
    return {
      id: e.id,
      from_id: e.from,
      to_id: e.to,
      relation: e.relation,
      method: e.method,
      confidence: e.evidence[0].confidence,
      evidence,
    }
  }
  const edges: ReturnType<typeof edge>[] = []
  function result(reason: string, more = false) {
    const cursor =
      more && !inspect && !isPath && edges.length
        ? sign(direct ? String(skip + edges.length) : edges.at(-1)!.id)
        : null
    const data = info(reason, cursor)
    if (isPath && more) return { ...data, nodes: [], edges: [], path: [] }
    return { ...data, nodes: [...selected.values()], edges, ...(isPath ? { path: walk.ids } : {}) }
  }
  if (inspect && roots.length) {
    const metadata = roots.map(id => render(get(id)))
    const compact = (n: number) => ({ ...info('token_limit'), nodes: metadata.slice(0, n), edges: [] })
    if (!fits(compact(metadata.length)))
      return finish(compact(fittingPrefix(metadata.length, n => fits(compact(n)))))
  }
  for (const id of after || inspect ? [] : walk.ids) {
    if (selected.size === limitNodes) return finish(result('node_limit', true))
    selected.set(id, render(get(id)))
    if (!fits(result(walk.reason))) {
      selected.delete(id)
      return finish(result('token_limit', true))
    }
  }
  // Round-robin evidence prevents long scripts from displacing other requested nodes.
  // Probe whole prefixes instead of tokenizing a growing JSON object for every row.
  if (inspect && roots.length) {
    const order: string[] = []
    let overflow = false
    for (let i = 0; i < 20; i++)
      for (const id of roots) {
        const available = rows.get(id)?.length ?? 0
        if (available > 20) overflow = true
        if (i < available) order.push(id)
      }
    function nodePage(length: number) {
      const take = new Map<string, number>()
      for (let i = 0; i < length; i++) take.set(order[i], (take.get(order[i]) ?? 0) + 1)
      const reason = overflow || length < order.length ? 'token_limit' : walk.reason
      return {
        ...info(reason),
        nodes: roots.map(id => render(get(id), rows.get(id)?.slice(0, take.get(id) ?? 0))),
        edges: [],
      }
    }
    return finish(nodePage(fittingPrefix(order.length, n => fits(nodePage(n)))))
  }
  const baseSize = selected.size
  const sizes = [baseSize]
  let reason = walk.reason
  for (let i = start; i < walk.edges.length; i++) {
    const e = walk.edges[i]
    if (edges.length === limitEdges) {
      reason = 'edge_limit'
      break
    }
    const extra = [...new Set([e.from, e.to])].filter((id) => !selected.has(id))
    if (selected.size + extra.length > limitNodes) {
      reason = 'node_limit'
      break
    }
    for (const id of extra) selected.set(id, render(get(id), rows.get(id)?.slice(0, 1)))
    edges.push(edge(e))
    sizes.push(selected.size)
  }
  const rendered = [...selected.values()]
  function page(length: number) {
    const more = start + length < walk.edges.length
    const cursor =
      more && length && !inspect && !isPath
        ? sign(direct ? String(skip + length) : edges[length - 1].id)
        : null
    const data = info(length < edges.length ? 'token_limit' : reason, cursor)
    if (isPath && more) return { ...data, nodes: [], edges: [], path: [] }
    return {
      ...data,
      nodes: rendered.slice(0, sizes[length]),
      edges: edges.slice(0, length),
      ...(isPath ? { path: walk.ids } : {}),
    }
  }
  if (isPath) return finish(fits(page(edges.length)) ? page(edges.length) : result('token_limit', true))
  const response = page(fittingPrefix(edges.length, (n) => fits(page(n))))
  if (inspect && edges.length && !response.edges.length) {
    // Keep identifiers, versions and locators even if repeated excerpts would consume the page.
    const slim = (n: number) => ({
      ...info('token_limit'),
      nodes: rendered.slice(0, sizes[n]).map(node => render(get(node.id))),
      edges: edges.slice(0, n).map(e => ({
        ...e, evidence: e.evidence.slice(0, 1).map(({ excerpt, ...proof }) => proof),
      })),
    })
    return finish(slim(fittingPrefix(edges.length, n => fits(slim(n)))))
  }
  const relations = body.relations as string[] | undefined
  if (
    path !== '/graph/expand' ||
    !snapshot.include_personal ||
    after ||
    (relations && !relations.includes('my_link'))
  )
    return finish(response)
  // Personal overlays are never assertion proofs or inputs to shared traversal.
  const links = await db.query<{ id: string; from_id: string; to_id: string }>(
    `select 'personal/'||entry_id::text id,refs[1] from_id,refs[2] to_id from lake.personal
      where workspace_id is not distinct from $1 and category='annotations' and payload->>'kind'='my_link'
        and (($3 <> 'in' and refs[1]=any($2::uuid[])) or ($3 <> 'out' and refs[2]=any($2::uuid[])))
      order by entry_id limit 101`,
    [snapshot.workspace_id, roots, body.direction ?? 'both'],
  )
  if (!links.rows.length) return finish(response)
  const ids = [...new Set(links.rows.flatMap((l) => [l.from_id, l.to_id]))]
  const endpoints = await db.query<{ item: Node }>('select item from lake.context_lookup($1,$2,$3)', [
    snapshot.workspace_id,
    JSON.stringify(sources),
    ids,
  ])
  const allowed = new Map(endpoints.rows.map(({ item }) => [item.id, item]))
  const shown = new Set(response.nodes.map((n) => n.id))
  const personal_edges = []
  for (const link of links.rows) {
    if (!allowed.has(link.from_id) || !allowed.has(link.to_id)) continue
    const extra = [link.from_id, link.to_id].filter((id) => !shown.has(id))
    if (
      shown.size + extra.length > limitNodes ||
      response.edges.length + personal_edges.length >= limitEdges ||
      personal_edges.length >= 100
    )
      break
    const additions = extra.map((id) => render(allowed.get(id)!))
    const entry = { ...link, relation: 'my_link', private: true }
    if (
      !fits({
        ...response,
        nodes: [...response.nodes, ...additions],
        personal_edges: [...personal_edges, entry],
      })
    )
      break
    personal_edges.push(entry)
    extra.forEach((id) => shown.add(id))
    response.nodes.push(...additions)
  }
  return finish(personal_edges.length ? { ...response, personal_edges } : response)
}
