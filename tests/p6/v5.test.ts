import { it, expect } from 'vitest'
import { analyze } from '../../src/graph/ast.ts'
import { structure } from '../../src/graph/structure.ts'
import { evaluate, overlap, components } from '../../src/graph/reasoning.ts'
it('distinguishes previous, literal, alias and external table without executing source', async () => {
  const code = `(function(current,previous){const item=current; item['priority']=previous.impact; var gr=new GlideRecord('problem');gr.addQuery('active',true); gr.urgency=1;gr.update(); current.priority.changesTo(1); gs.eventQueue('incident.priority.1',current);})(current,previous)`
  const obs = (await analyze(code)).observations
  expect(obs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'priority', relation: 'writes' }),
      expect.objectContaining({ name: 'impact', relation: 'reads', receiver: 'previous' }),
      expect.objectContaining({ name: 'active', table: 'problem', relation: 'reads' }),
      expect.objectContaining({ name: 'urgency', table: 'problem', relation: 'writes' }),
      expect.objectContaining({ name: 'priority', purpose: 'changesTo' }),
      expect.objectContaining({ name: 'incident.priority.1', relation: 'emits' }),
    ]),
  )
  const alt = await analyze('var x=current; x=other; x.priority=2;')
  expect(alt.observations.some((o) => o.name === 'priority')).toBe(false)
})
it('keeps policy conditions scoped and distinct from record writes', async () => {
  const fields = { table: 'incident', conditions: 'impact=1^ORurgency=2' }
  const result = await structure({
    kind: 'ui_policy',
    fields,
    readers: { u: Object.keys(fields) },
    externalId: 'a',
    locator: 'a',
  })
  expect(result.refs.filter((r) => r.relation === 'reads').map((r) => r.term)).toEqual([
    'field/incident.impact',
    'field/incident.urgency',
  ])
})
it('handles OR groups, alternatives, incomplete values and change operators with three-valued logic', () => {
  const q = 'impact=1^ORimpact=2^priorityVALCHANGES^NQactive=false'
  expect(evaluate(q, { impact: 2, priority: 1 }, { priority: 3 })).toBe(true)
  expect(evaluate(q, { impact: 1, priority: 1, active: true }, { priority: 1 })).toBe(false)
  expect(evaluate(q, { impact: 1, active: true }, {})).toBe(null)
  expect(evaluate('priority=javascript:evil()', { priority: 'x' }, {})).toBe(null)
  expect(overlap('priority=1', 'priority=2')).toBe('disjoint')
  expect(overlap('priorityIN1,2', 'priority=1')).toBe('compatible')
  expect(overlap('priorityISNOTEMPTY', 'priorityISEMPTY')).toBe('disjoint')
  expect(overlap('priority=1^ORpriority=2', 'priority=2')).not.toBe('disjoint')
})
it('detects only cyclic components, separating sibling readers', () => {
  expect(
    components([
      ['a', 'b'],
      ['b', 'a'],
      ['b', 'c'],
      ['c', 'd'],
    ]),
  ).toEqual([['a', 'b']])
})
