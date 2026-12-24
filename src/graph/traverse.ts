import type { Edge, Graph } from './visibility.ts'
export type Options = {
  direction?: 'in' | 'out' | 'both'
  relations?: readonly string[]
  depth?: number
  candidates?: number
  ms?: number
  personal?: boolean
  inferred?: boolean
}
type Result = {
  status: 'found' | 'complete' | 'not_found' | 'limit' | 'incomplete'
  nodes: string[]
  edges: Edge[]
}
function walk(graph: Graph, start: string, end: string | undefined, options: Options): Result {
  const {
    depth = 4,
    candidates = 500,
    ms = 100,
    direction = 'out',
    relations,
    personal = false,
    inferred = false,
  } = options
  if (
    ![depth, candidates, ms].every(Number.isSafeInteger) ||
    depth < 0 ||
    depth > 16 ||
    candidates < 1 ||
    candidates > 5000 ||
    ms < 1 ||
    ms > 1000 ||
    !['in', 'out', 'both'].includes(direction)
  )
    throw Error('invalid_limits')
  const deadline = performance.now() + ms
  const nodes: string[] = [],
    edges: Edge[] = []
  const result = (status: Result['status']): Result => ({
    nodes: end === undefined ? nodes : [],
    edges: end === undefined ? edges : [],
    status,
  })
  if (graph.limited) return result('limit')
  const visible = new Map(graph.nodes.filter((n) => personal || !n.private).map((n) => [n.id, n.version]))
  if (!visible.has(start) || (end !== undefined && !visible.has(end))) return result('not_found')
  const adjacency = new Map<string, Array<[string, Edge]>>()
  function add(a: string, b: string, e: Edge) {
    const list = adjacency.get(a) ?? []
    list.push([b, e])
    adjacency.set(a, list)
  }
  for (const edge of graph.edges) {
    if (performance.now() > deadline) return result('limit')
    if (
      (edge.private && !personal) ||
      !visible.has(edge.from) ||
      !visible.has(edge.to) ||
      !edge.evidence.length ||
      (!inferred && ['similar_to', 'related', 'mentions'].includes(edge.relation)) ||
      (relations && !relations.includes(edge.relation))
    )
      continue
    // A proof can belong to a third node or to the child of a reverse declaration.
    const evidence = edge.evidence.filter((proof) => {
      const target = proof.owner === edge.to && edge.relation !== 'contains' ? edge.from : edge.to
      return (
        visible.get(proof.owner) === proof.version &&
        visible.get(target) === proof.targetVersion &&
        (!proof.receiver || visible.get(proof.receiver.id) === proof.receiver.version) &&
        (proof.inheritance ?? []).every(
          (dep) => visible.get(dep.child) === dep.version && visible.get(dep.parent) === dep.parentVersion,
        )
      )
    })
    if (!evidence.length) continue
    const allowed = evidence.length === edge.evidence.length ? edge : { ...edge, evidence }
    if (direction !== 'in') add(edge.from, edge.to, allowed)
    if (direction !== 'out') add(edge.to, edge.from, allowed)
  }
  const seen = new Set<string>([start]),
    used = new Set<string>()
  const queue = [{ id: start, path: [start], steps: [] as Edge[] }]
  let count = 0,
    limited = false
  for (const { id, path, steps } of queue) {
    if (performance.now() > deadline) return result('limit')
    if (id === end) return { status: 'found', nodes: path, edges: steps }
    nodes.push(id)
    for (const [next, e] of adjacency.get(id) ?? []) {
      if (++count > candidates || performance.now() > deadline) return result('limit')
      if (steps.length >= depth) {
        if (!seen.has(next)) limited = true
        continue
      }
      if (!used.has(e.id)) {
        edges.push(e)
        used.add(e.id)
      }
      if (seen.has(next)) continue
      seen.add(next)
      queue.push({ id: next, path: [...path, next], steps: [...steps, e] })
    }
  }
  return result(
    limited
      ? 'limit'
      : graph.gaps.some((g) => visible.has(g.owner) && (direction !== 'out' || seen.has(g.owner)))
        ? 'incomplete'
        : end === undefined
          ? 'complete'
          : 'not_found',
  )
}
export const expand = (g: Graph, start: string, options: Options = {}) => walk(g, start, undefined, options)
export const path = (g: Graph, start: string, end: string, options: Options = {}) =>
  walk(g, start, end, options)
export const impact = (g: Graph, start: string, options: Pick<Options, 'depth' | 'candidates' | 'ms'> = {}) =>
  walk(g, start, undefined, {
    ...options,
    direction: 'in',
    personal: false,
    inferred: false,
    relations: [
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
    ],
  })
