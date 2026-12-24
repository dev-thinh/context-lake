import type { Graph, Edge } from '../graph/visibility.ts'

export const dependencies = new Set([
  'reads',
  'writes',
  'calls',
  'uses_table',
  'overrides',
  'governs_fields',
  'policy',
  'applies_to',
  'references',
  'extends',
  'governs',
  'targets',
])

// Stable multi-root BFS. Keep the real endpoints even when traversing a reverse
// dependency. A page can repeat its parent so no edge points outside the page.
export function traverse(graph: Graph, path: string, body: Record<string, unknown>, roots: string[]) {
  const impact = path === '/impact'
  const target = body.to_id as string | undefined
  const direction = body.direction ?? (impact ? 'in' : 'both')
  const depth = Number(body.depth ?? body.max_hops ?? (target ? 6 : 1))
  const relations = body.relations as string[] | undefined
  const adjacency = new Map<string, Array<[string, Edge]>>()
  function add(id: string, to: string, e: Edge) {
    const entries = adjacency.get(id) ?? []
    entries.push([to, e])
    adjacency.set(id, entries)
  }
  for (const edge of graph.edges) {
    if (relations && !relations.includes(edge.relation)) continue
    if (impact && (edge.private || !dependencies.has(edge.relation))) continue
    if (direction !== 'in') add(edge.from, edge.to, edge)
    if (direction !== 'out') add(edge.to, edge.from, edge)
  }
  const seen = new Set(roots)
  const queue = roots.map((id) => ({ id, ids: [id], steps: [] as Edge[] }))
  const edges = new Map<string, Edge>()
  let reason = 'complete'
  for (const { id, ids, steps } of queue) {
    if (id === target) return { edges: steps, ids, reason: 'complete' }
    for (const [next, edge] of adjacency.get(id) ?? []) {
      if (steps.length === depth) {
        if (!seen.has(next) && reason !== 'visit_limit') reason = target ? 'hop_limit' : 'depth'
        continue
      }
      if (!seen.has(next)) {
        if (seen.size >= 1000) {
          reason = 'visit_limit'
          continue
        }
        seen.add(next)
        queue.push({ id: next, ids: [...ids, next], steps: [...steps, edge] })
      }
      edges.set(edge.id, edge)
    }
  }
  return { edges: target ? [] : [...edges.values()], ids: target ? [] : roots, reason }
}
