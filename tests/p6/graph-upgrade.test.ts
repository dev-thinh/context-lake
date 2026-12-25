import { it, expect } from 'vitest'
import { analyze } from '../../src/graph/ast.ts'
import { evaluate, overlap } from '../../src/graph/reasoning.ts'
import { isolated } from '../../src/documents/parse.ts'
import { proofRow } from '../../src/retrieval/service.ts'
import type { Node } from '../../src/graph/visibility.ts'
import type { Row } from '../../src/retrieval/citations.ts'
import { analyzeTable } from '../../src/retrieval/tableAnalysis.ts'
import type { Snapshot } from '../../src/context/resolve.ts'
import type { Sql } from '../../src/db/transaction.ts'
import { structure } from '../../src/graph/structure.ts'

it('matches proof ranges and Markdown lines only in the cited owner version', () => {
  const n = { source: 's', id: 'id', version: 'v' } as Node
  const row = (field: string, body: string, start: number) =>
    ({
      body,
      citation: {
        resource: 'id',
        source: 's',
        version: 'v',
        field,
        start,
        end: start + body.length,
        locator: 'document/a#L5-L6#' + field,
      },
    }) as Row
  const rows = [
    row('filter_condition', 'state=2', 0),
    row('body', 'intro\n', 0),
    row('body', '[link](a.md)', 6),
  ]
  expect(proofRow(rows, n, { version: 'v', locator: 'r#filter_condition@0-7' }, 'ast')).toBe(rows[0])
  expect(proofRow(rows, n, { version: 'v', locator: 'document/a#L6:1' }, 'markdown')).toBe(rows[2])
  expect(proofRow(rows, n, { version: 'other', locator: 'document/a#L6:1' }, 'markdown')).toBeUndefined()
})

it('recognizes static include candidates and scheduled events, suppressing shadowed names', async () => {
  const r = await analyze(
    "Helper.work(); x_app.Helper.run(); function local(Helper){ Helper.work() }; gs.eventQueueScheduled('app.ready',current);",
  )
  expect(r.observations.map((o) => [o.relation, o.name])).toEqual([
    ['calls', 'Helper'],
    ['calls', 'x_app.Helper'],
    ['emits', 'app.ready'],
  ])
})

it('resolves aliases per method and isolates a shadowed current', async () => {
  const r = await analyze(`var obj = {
    a: function(current){ var gr=new GlideRecord('incident'); gr.state=1; current.fake=2 },
    b: function(){ var gr; gr=new GlideRecord('task'); gr.setLimit(1);
      gr.addQuery('caller_id.vip',true); gr.updateMultiple(); gr.priority=1 }
  }; current.operation(); current.valid=1`)
  expect(r.observations.filter((o) => o.relation === 'writes').map((o) => [o.table, o.name])).toEqual([
    ['incident', 'state'],
    ['task', 'priority'],
    [undefined, 'valid'],
  ])
  expect(r.observations).toContainEqual(
    expect.objectContaining({ table: 'task', name: 'updateMultiple', relation: 'effect' }),
  )
  expect(r.observations.some((o) => o.name === 'fake')).toBe(false)
})
it('keeps unknown distinct from unrestricted and unescapes literal carets', () => {
  expect(evaluate('', {})).toBe(true)
  expect(overlap('', 'state=2')).toBe('compatible')
  expect(overlap('xISNULL', 'xISNOTNULL')).toBe('disjoint')
  expect(evaluate('xLIKEb^^c^xSTARTSWITHa^xENDSWITHc^xSAMEASy', { x: 'ab^c', y: 'ab^c' })).toBe(true)
  expect(evaluate('xNSAMEASy', { x: 'a' })).toBeNull()
})
it('routes shorthand through mapping and ignores inline code', async () => {
  const [section] = await isolated(Buffer.from('[[incident.priority]] `[[task.state]]`'), 'rules.md')
  expect(section.links.map((l) => l.target)).toEqual(['lake://mapped/field/incident.priority'])
})

it('preserves declarative abort and ignores a disabled advanced script', async () => {
  const fields = {
    collection: 'incident',
    advanced: 'false',
    abort_action: 'true',
    script: 'current.priority=2',
  }
  const data = await structure({
    kind: 'business_rule',
    fields,
    externalId: 'r',
    locator: 'r',
    readers: { a: Object.keys(fields) },
  })
  expect(data.refs.some((r) => r.relation === 'writes')).toBe(false)
  expect(data.effects.some((t) => t.name === 'abort_action')).toBe(true)
})

it('finds off-page conflicts, reverse callers and cross-table jobs without inventing recursion', async () => {
  const pin = {
    workspace_id: 'w',
    snapshot_id: 'snap',
    sources: [{ source_id: 's', coverage: 'complete' }],
    warnings: [],
  } as unknown as Snapshot
  const items: Record<string, unknown>[] = []
  function node(id: string, kind: string, order = 0) {
    items.push({
      id,
      kind,
      source: 's',
      version: 'v',
      label: id,
      active: true,
      private: false,
      analysis: { action_update: 'true', order: String(order), when: 'before', filter_condition: '' },
    })
  }
  function edge(from: string, to: string, relation: string) {
    items.push({
      from,
      to,
      relation,
      method: 'ast',
      private: false,
      owner: from,
      locator: 'x',
      version: 'v',
      targetVersion: 'v',
    })
  }
  node('task', 'table')
  node('task.state', 'field')
  items.push({ resolved: 'task.state', name: 'task.state' })
  for (let i = 0; i < 45; i++) {
    const id = 'rule' + i
    node(id, 'business_rule', 45 - i)
    edge(id, 'task', 'applies_to')
    edge(id, 'task.state', 'reads')
    if (i === 0 || i === 44) edge(id, 'task.state', 'writes')
  }
  node('helper', 'script_include')
  node('caller', 'ui_action')
  node('job', 'scheduled_job')
  edge('job', 'task', 'uses_table')
  edge('job', 'task.state', 'writes')
  edge('helper', 'task.state', 'writes')
  edge('caller', 'helper', 'calls')
  const db = {
    query: async (sql: string) => ({
      rows: sql.includes('focused_analysis') ? items.map((item) => ({ item })) : [],
    }),
  } as Sql
  const args = { table: 'task', fields: ['state'], max_tokens: 16000 }
  const result = await analyzeTable(db, pin, args)
  expect(result.pairs).toContainEqual({
    a: 'rule0',
    b: 'rule44',
    reason: 'shared_write',
    conditions: 'compatible',
  })
  expect(result.cycles[0].ids).toContain('rule44')
  const page = await analyzeTable(db, pin, { ...args, offset: 40 })
  expect(page.objects.find((o) => o.id === 'caller')?.distance).toBe(2)
  expect(page.objects.find((o) => o.id === 'job')?.cross_table).toBe(true)
  const order = await analyzeTable(db, pin, { ...args, view: 'order' })
  expect(order.objects[0].id).toBe('rule44')
  items.splice(
    items.findIndex((o) => o.from === 'rule44' && o.relation === 'writes'),
    1,
  )
  expect((await analyzeTable(db, pin, args)).cycles).toEqual([])
})
