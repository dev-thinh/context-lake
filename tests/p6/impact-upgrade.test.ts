import { expect, it } from 'vitest'
import { structure } from '../../src/graph/structure.ts'
import { copilotSession } from '../../src/mcp/copilot.ts'

async function edges(filter_condition: string, template = '', allowed = true) {
  const fields = { collection: 'incident', filter_condition, template, script: '', condition: '' }
  return (
    await structure({
      fields,
      kind: 'business_rule',
      externalId: 'sys_script/test',
      locator: 'test',
      readers: allowed
        ? { u: Object.keys(fields) }
        : { u: ['collection'], v: ['filter_condition', 'template'] },
    })
  ).refs
}
it('indexes filter-only rules, alternatives, dot walks and declarative writes with evidence', async () => {
  const rows = await edges(
    'incident_state=1^assigned_toISNOTEMPTY^ORassignment_groupVALCHANGES^NQcaller_id.vip=true^EQ',
    'incident_state=2^assigned_to=^EQ',
  )
  expect(rows.filter((x) => x.relation === 'reads').map((x) => x.term)).toEqual([
    'field/incident.incident_state',
    'field/incident.assigned_to',
    'field/incident.assignment_group',
    'field/incident.caller_id',
  ])
  expect(rows.filter((x) => x.relation === 'writes').map((x) => x.term)).toEqual([
    'field/incident.incident_state',
    'field/incident.assigned_to',
  ])
  expect(rows[2].required).toEqual(['collection', 'filter_condition'])
  expect(rows[2].locator).toContain('#filter_condition')
})
it('does not infer dependencies from literals, directives, malformed clauses or disjoint grants', async () => {
  expect(
    (await edges('descriptionLIKEassigned_to^^fake=1^ORDERBYpriority^BAD^EQ'))
      .filter((x) => x.relation === 'reads')
      .map((x) => x.term),
  ).toEqual(['field/incident.description'])
  expect((await edges('assigned_toISEMPTY', 'state=1', false)).map((x) => x.relation)).toEqual(['applies_to'])
})
it('returns actionable parameter bounds', async () => {
  const h = copilotSession(async () => {
    throw Error('unexpected')
  })
  const r = await h({
    jsonrpc: '2.0',
    method: 'tools/call',
    id: 1,
    params: {
      name: 'lake_expand',
      arguments: { snapshot_id: 's', root_ids: ['r'], limit_nodes: 200, max_tokens: 12000, cursor: null },
    },
  })
  expect(JSON.stringify(r)).toMatch(/limit_nodes.*100/)
  expect(JSON.stringify(r)).toMatch(/max_tokens.*8000/)
})
it('exposes scoped analysis', async () => {
  const h = copilotSession(async () => {
    throw Error('unexpected')
  })
  expect(JSON.stringify(await h({ jsonrpc: '2.0', method: 'tools/list', id: 1 }))).toContain(
    'lake_analyze_impact',
  )
})
