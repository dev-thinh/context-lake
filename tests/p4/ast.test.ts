import { it, expect } from 'vitest'
import { analyze } from '../../src/graph/ast.ts'
import { mkdir, writeFile } from 'node:fs/promises'
it('includes the literal field argument in method evidence', async () => {
  const source = "current.setValue(\n  'state', 1); current.getValue('priority')"
  const result = await analyze(source)
  expect(
    result.observations.map((o) => {
      const [a, b] = o.locator.split('@')[1].split('-').map(Number)
      return source.slice(a, b)
    }),
  ).toEqual(["current.setValue(\n  'state', 1)", "current.getValue('priority')"])
})
it('G4.2 identifies static directions and locators, without executing a rule', async () => {
  const result = await analyze(`(function executeRule(current, previous){
 current.priority = current.impact; // current.phantom
 "current.fake"; current[key]; current.count++;
 new NotificationService().send(current); throw Error()
 })(current, previous)`)
  expect(result.observations.map((o) => [o.relation, o.name])).toEqual([
    ['writes', 'priority'],
    ['reads', 'impact'],
    ['unknown', ''],
    ['reads', 'count'],
    ['writes', 'count'],
    ['calls', 'NotificationService'],
  ])
  expect(result.observations[0].locator).toMatch(/^script#L2:2@/)
  await mkdir('artifacts/p4', { recursive: true })
  await writeFile('artifacts/p4/ast.json', JSON.stringify(result, null, 2))
})
it('fails closed for shadowing, reassignment, malformed and oversized scripts', async () => {
  for (const source of [
    'function f(current){ current.a=3 }',
    'current=x; current.a=2',
    'let {current}=other; current.a',
    'current.a = ;',
    'x'.repeat(262145),
  ]) {
    const result = await analyze(source)
    expect(result.error).toBeTruthy()
    expect(result.observations).toEqual([])
  }
  expect((await analyze('current.a'.repeat(25000), 1)).error).toBe('limit')
})

it('skips ungranted code and marks malformed approved scripts without discarding metadata', async () => {
  const { structure } = await import('../../src/graph/structure.ts')
  const input = {
    kind: 'business_rule',
    externalId: 'sys_script/rule',
    locator: 'sys_script/rule#name',
    fields: { script: 'current.field=;', collection: 'incident' },
  }
  const hidden = await structure({ ...input, readers: { actor: ['collection'], other: ['script'] } })
  expect(hidden.refs.map((r) => r.relation)).toEqual(['applies_to'])
  const approved = await structure({ ...input, readers: { actor: ['collection', 'script'] } })
  expect(approved.refs.map((r) => r.term)).toEqual(['table/incident', 'syntax'])
})
