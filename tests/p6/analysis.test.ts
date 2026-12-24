import { it, expect } from 'vitest'
import { analyzeImpact } from '../../src/mcp/analysis.ts'

it('merges two inherited fields, distinguishes siblings from downstream readers and keeps filter-only evidence', async () => {
  const calls: string[] = []
  const node = (id: string, kind: string, name: string) => ({ id, name, kind, source_id: 's' })
  const tables = [node('i', 'table', 'incident'), node('p', 'table', 'parent'), node('t', 'table', 'task')]
  const fields = [
    node('a', 'field', 'task.assigned_to'),
    node('g', 'field', 'task.assignment_group'),
    node('c', 'field', 'task.count'),
  ]
  const rules = Array.from({ length: 10 }, (_, i) => ({
    ...node('r' + i, 'business_rule', 'Rule ' + i),
    category: i < 5 ? 'direct' : 'parent',
    active: true,
    target: i < 5 ? 'incident' : 'task',
  }))
  const edges = rules.map((r, i) => ({
    from_id: r.id,
    to_id: i < 6 ? 'a' : i < 8 ? 'g' : 'c',
    relation: i === 9 ? 'writes' : 'reads',
    evidence: [{ locator: 'sys_script/x#filter_condition@0-12' }],
  }))
  edges.push({ ...edges[0], to_id: 'g' }, { ...edges[6], to_id: 'c', relation: 'writes' })
  const read = async (route: string, b: Record<string, unknown>): Promise<Record<string, unknown>> => {
    calls.push(route)
    if (route === 'graph/rules') return { items: [{ ...tables[0], category: 'table' }, ...rules] }
    if (route === 'search') return { items: fields }
    if (route === 'inspect')
      return {
        nodes: (b.resource_ids as string[]).map((id) => {
          const attrs = {
            action_update: 'true',
            order: '100',
            when: 'before',
            filter_condition: id === 'r0' ? 'assigned_toISNOTEMPTY' : 'state=1^ORstate=2^assigned_toISEMPTY',
          }
          return {
            ...node(id, 'business_rule', id),
            evidence: Object.entries(attrs).map(([k, v]) => ({
              locator: 'sys_script/' + id + '#name#' + k + '@0-' + v.length,
              excerpt: v,
            })),
          }
        }),
      }
    const roots = b.root_ids as string[]
    if ((b.relations as string[])[0] === 'extends') {
      const parent = tables[tables.findIndex((t) => t.id === roots[0]) + 1]
      return {
        nodes: tables,
        edges: parent ? [{ from_id: roots[0], to_id: parent.id, relation: 'extends' }] : [],
      }
    }
    const hits = edges.filter(
      (e) =>
        roots.includes(b.direction === 'in' ? e.to_id : e.from_id) &&
        (b.relations as string[]).includes(e.relation),
    )
    return { nodes: fields, edges: hits }
  }
  const input = { table: 'incident', fields: ['assignment_group', 'assigned_to'] }
  const x = await analyzeImpact(read, 's', input, 323)
  expect(x.counts).toEqual({
    applicable: 10,
    matched: 8,
    on_table: 5,
    inherited: 3,
    active: 8,
    inactive: 0,
    indirect: 1,
  })
  expect(x.rules.map((r) => r.id)).not.toContain('r9')
  expect(x.rules.find((r) => r.id === 'r0')?.matched).toHaveLength(2)
  expect(x.rules.find((r) => r.id === 'r0')?.values?.filter_condition).toBe('assigned_toISNOTEMPTY')
  expect(x.lineage).toHaveLength(3)
  expect(calls.filter((c) => c === 'graph/rules')).toHaveLength(1)
  expect(x.metrics.api_calls).toBe(calls.length)
  expect(x.pairs.some((p) => p.reason === 'opposite_empty_checks_same_state')).toBe(true)
  expect((await analyzeImpact(read, 's', { ...input, depth: 2 }, 323)).counts.indirect).toBe(0)
})
