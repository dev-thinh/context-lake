import { expect, it } from 'vitest'
import { expand, path, impact } from '../../src/graph/traverse.ts'
import type { Graph, Edge } from '../../src/graph/visibility.ts'
function edge(from: string, to: string, personal = false, relation = 'reads'): Edge {
  return {
    id: from + to + relation,
    from,
    to,
    relation,
    private: personal,
    method: 'ast',
    evidence: [
      {
        owner: personal ? 'note' : from,
        version: 'v1',
        targetVersion: 'v1',
        locator: '#L1',
        confidence: 1,
        extractor: 'test',
      },
    ],
  }
}
const graph: Graph = {
  nodes: ['a', 'b', 'c', 'd', 'note'].map((id) => ({
    id,
    kind: 'field',
    version: 'v1',
    revision: '1',
    epoch: '1',
    source: 's',
    private: id === 'note',
  })),
  edges: [
    edge('a', 'hidden'),
    edge('hidden', 'd'),
    edge('a', 'd', true),
    edge('a', 'd', false, 'related'),
    edge('a', 'b'),
    edge('b', 'c'),
    edge('c', 'a'),
    edge('c', 'd'),
  ],
  gaps: [],
  limited: false,
}
it('G4.4 ignores hidden shortcuts, private proofs and cycles in both directions', () => {
  expect(path(graph, 'a', 'd').nodes).toEqual(['a', 'b', 'c', 'd'])
  expect(path(graph, 'd', 'a', { direction: 'in' }).nodes).toEqual(['d', 'c', 'b', 'a'])
  expect(path(graph, 'a', 'd', { personal: true }).nodes).toEqual(['a', 'd'])
  expect(impact(graph, 'd').nodes).toEqual(['d', 'c', 'b', 'a'])
  expect(expand(graph, 'a').edges).toHaveLength(4)
  expect(path(graph, 'd', 'a')).toEqual({ nodes: [], edges: [], status: 'not_found' })
  expect(path(graph, 'a', 'hidden')).toEqual(path(graph, 'a', 'missing'))
  expect(path(graph, 'a', 'd', { relations: ['writes'] }).status).toBe('not_found')
})
it('G4.4 keeps bounded results distinct from gaps and absence', () => {
  expect(path(graph, 'a', 'd', { depth: 2 }).status).toBe('limit')
  expect(expand(graph, 'a', { candidates: 1 }).status).toBe('limit')
  expect(
    path({ ...graph, gaps: [{ incomplete: true, owner: 'd', reason: 'syntax', locator: 'x' }] }, 'd', 'a')
      .status,
  ).toBe('incomplete')
  expect(() => expand(graph, 'a', { depth: 17 })).toThrow()
  expect(
    expand(
      { ...graph, edges: Array.from({ length: 1000 }, (_, i) => ({ ...edge('a', 'b'), id: String(i) })) },
      'a',
      { candidates: 20 },
    ).edges,
  ).toHaveLength(20)
})

it('G4.4 filters individual proofs, including private owners and stale inheritance', () => {
  const shared = edge('a', 'd')
  const proof = shared.evidence[0]
  const mixed = {
    ...shared,
    evidence: [
      { ...proof, owner: 'note' },
      { ...proof, version: 'old' },
      { ...proof, targetVersion: 'old' },
      {
        ...proof,
        inheritance: [
          { child: 'b', version: 'v1', parent: 'c', parentVersion: 'old', locator: 'super_class' },
        ],
      },
      proof,
    ],
  }
  const snapshot = { ...graph, edges: [mixed] }
  expect(impact(snapshot, 'd').edges[0].evidence).toEqual([proof])
  expect(path(snapshot, 'a', 'd', { personal: true }).edges[0].evidence).toHaveLength(2)
  mixed.evidence.pop()
  expect(path(snapshot, 'a', 'd').status).toBe('not_found')
  expect(impact(snapshot, 'd').nodes).toEqual(['d'])
})
