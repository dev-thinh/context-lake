import type { Sql } from '../db/transaction.ts'
import { digest } from '../resources/normalize.ts'

export type Node = {
  id: string
  kind: string
  label?: string | null
  observedAt?: string
  active?: boolean | null
  source: string
  epoch: string
  revision: string
  version: string
  private: boolean
}
export type Evidence = {
  owner: string
  version: string
  targetVersion: string
  locator: string
  extractor: string
  proof?: string
  receiver?: { id: string; version: string } | null
  inheritance?: Array<{
    child: string
    version: string
    parent: string
    parentVersion: string
    locator: string
  }>
  confidence: 1
}
type Assertion = Evidence & { from: string; to: string; relation: string; method: string; private: boolean }
export type Edge = Pick<Assertion, 'from' | 'to' | 'relation' | 'method' | 'private'> & {
  id: string
  evidence: Evidence[]
}
type Gap = { incomplete: true; owner: string; reason: string; locator: string }
export type Graph = { nodes: Node[]; edges: Edge[]; gaps: Gap[]; limited: boolean }
export type GraphRow = { item: Node | Assertion | Gap }

// Request-local snapshot. Never reuse across transactions or actors.
export async function snapshot(db: Sql, workspace: string, personal = false): Promise<Graph> {
  const { rows } = await db.query<GraphRow>(
    'select item from lake.graph_snapshot($1,$2) limit 20001',
    [workspace, personal],
  )
  return parseGraph(rows)
}

export function parseGraph(rows: GraphRow[]): Graph {
  if (rows.length > 20000) return { nodes: [], edges: [], gaps: [], limited: true }
  const nodes: Node[] = [],
    gaps: Gap[] = []
  const grouped = new Map<string, Edge>()
  for (const { item } of rows) {
    if ('id' in item) nodes.push(item)
    else if ('incomplete' in item) gaps.push(item)
    else {
      const { from, to, relation, method, private: personal, ...proof } = item
      const base = { from, to, relation, method, private: personal }
      const key = digest(base)
      const edge = grouped.get(key) ?? { ...base, id: key, evidence: [] }
      edge.evidence.push(proof)
      grouped.set(key, edge)
    }
  }
  const edges = [...grouped.values()]
  for (const e of edges) {
    e.evidence.sort((a, b) => digest(a).localeCompare(digest(b)))
    e.id = digest([
      e.id,
      e.evidence.map((v) => [
        v.owner,
        v.version,
        v.targetVersion,
        v.locator,
        v.extractor,
        v.proof,
        v.receiver,
        v.inheritance,
      ]),
    ])
  }
  return {
    nodes: nodes.sort((a, b) => a.id.localeCompare(b.id)),
    edges: edges.sort((a, b) => a.id.localeCompare(b.id)),
    gaps: gaps.sort((a, b) => digest(a).localeCompare(digest(b))),
    limited: false,
  }
}
