import { expect, it } from 'vitest'
// @ts-expect-error The web client uses ES modules directly in Chromium.
import { edgeLanes, mergeGraph, evidence, warning, transferIntent, excerptTitle, ruleIntent, fieldIntent, fieldEffect, fieldDependencies } from '../../apps/web/graph.js'
import { fieldIntent as apiFieldIntent } from '../../src/context/fieldImpact.ts'

it('routes field impact to table dependencies, skipping unrelated Markdown and sibling rules', async () => {
  for (const parse of [fieldIntent, apiFieldIntent]) {
    for (const question of ['thay đổi assignment group trên incident thì có ảnh hưởng gì',
      'Đổi nhóm phân công trên Incident?', 'Impact of changing incident.assignment_group']) {
      expect(parse(question)).toEqual({ table:'incident', field:'assignment_group' })
    }
    expect(parse('The assignment limits the scope of the team')).toBeUndefined()
    expect(parse('Có bao nhiêu Business Rule đang bật?')).toBeUndefined()
  }
  const table = {id:'i',name:'incident',source_id:'s',category:'table'}
  const post = async (path:string, body:any) => {
    if (path === 'graph/rules') return {items:[table,{id:'r',source_id:'s',category:'parent',active:true}]}
    if (path === 'search') {
      expect(body.filters).toEqual({source_ids:['s'],kinds:['field']})
      return {items:[{id:'f',kind:'field',name:'task.assignment_group',source_id:'s'}]}
    }
    expect(path).toBe('graph/expand')
    if (body.direction === 'out') return {nodes:[{id:'t',name:'task',kind:'table',source_id:'s'}],
      edges:[{from_id:'i',to_id:'t',relation:'extends'}]}
    if (!body.cursor) return {edges:[{from_id:'sibling',to_id:'f',relation:'writes'}],next_cursor:'p2'}
    return {edges:[{from_id:'r',to_id:'f',relation:'reads'}]}
  }
  const result = await fieldDependencies(post,{table:'incident',field:'assignment_group'},['s'])
  expect(result.rows.map((r:any)=>r.id)).toEqual(['r'])
  const rule = {locator:'r#script@0-32',excerpt:'current.reassignment_count += 1;',
    evidence:[{locator:'r#condition@0-34',excerpt:'current.assignment_group.changes()'}]}
  expect(fieldEffect('assignment_group',rule).facts.join()).toContain('reassignment_count')
  expect(fieldEffect('priority',rule).facts).toEqual([])
})
it('separates parallel and opposite edges, including self loops', () => {
  const edges = ['ab', 'ab', 'ba', 'aa', 'aa'].map(([from_id, to_id], id) => ({ id, from_id, to_id }))
  const lanes = edgeLanes(edges)
  expect(edges.map((e) => lanes.get(e.id).offset)).toEqual([-1, 0, 1, -0.5, 0.5])
})
it('matches rule questions with or without accents and scopes a selected table', () => {
  const selected = { id: 'i', name: 'incident', kind: 'table' }
  expect(ruleIntent('CÁC RULE ẢNH HƯỚNG ĐẾN INCIDENT LÀ GÌ')).toEqual({ table: 'incident' })
  expect(ruleIntent('cac rule anh huong den incident la gi', selected)).toEqual({
    table: 'incident',
    table_id: 'i',
  })
  expect(ruleIntent('Business rules for change_request', selected)).toEqual({ table: 'change_request' })
  expect(ruleIntent('Các quy tắc của bảng này?', selected)).toEqual({ table: 'incident', table_id: 'i' })
  expect(ruleIntent('Incident là gì?', selected)).toBeUndefined()
  expect(ruleIntent('How many active business rules?')).toBeUndefined()
  expect(ruleIntent('Có bao nhiêu Business Rule?')).toBeUndefined()
})
it('balances ten visible neighbours around the anchor without moving existing nodes', () => {
  const model = { nodes: new Map(), edges: new Map() }
  mergeGraph(model, { nodes: [{ id: 'root' }], edges: [] })
  const nodes = Array.from({ length: 10 }, (_, i) => ({ id: String(i) }))
  mergeGraph(model, { nodes, edges: [] }, 'root')
  const positions = Array.from(model.nodes.values())
  expect(positions.filter((p) => p.x < 0)).toHaveLength(5)
  expect(positions.filter((p) => p.x > 0)).toHaveLength(5)
  for (const a of positions)
    for (const b of positions) {
      if (a !== b) expect(Math.abs(a.x - b.x) >= 204 || Math.abs(a.y - b.y) >= 68).toBe(true)
    }
})
it('merges overlapping pages and cycles by id, preserves positions and does not add hidden endpoints', () => {
  const model = { nodes: new Map(), edges: new Map() }
  const nodes = ['dev', 'test', 'docs'].map((id) => ({ id, name: 'Payments' }))
  const edges = ['a', 'b', 'c'].map((id, i) => ({ id, from_id: nodes[i].id, to_id: nodes[(i + 1) % 3].id }))
  mergeGraph(model, { nodes: nodes.slice(0, 2), edges })
  expect([...model.edges.keys()]).toEqual(['a'])
  model.nodes.get('test').x = -20
  mergeGraph(model, { nodes, edges }, 'test')
  expect(model.nodes.size).toBe(3)
  expect(model.edges.size).toBe(3)
  expect(model.nodes.get('test').x).toBe(-20)
  expect(
    warning({ truncated: true, stop_reason: 'visit_limit', warnings: [{ code: 'PARTIAL_COVERAGE' }] }),
  ).toContain('một phần')
  expect(evidence({ version: '2', locator: 'DEV' })).toBe('DEV · v2')
})

// @ts-expect-error Browser-native module
import { visibleGraph } from '../../apps/web/graph-renderer.js'
// @ts-expect-error Browser-native module
import { arrange } from '../../apps/web/graph.js'
it('filters relations by both visible endpoints without changing the loaded graph', () => {
  const nodes = new Map(
    ['a', 'b', 'c', 'd'].map((id) => [id, { id, kind: 'table', source_id: id === 'd' ? 'test' : 'dev' }]),
  )
  const edges = new Map(
    ['b', 'c', 'd'].map((id) => [id, { id, from_id: 'a', to_id: id, relation: 'contains' }]),
  )
  const visible = visibleGraph(
    { nodes, edges },
    { hidden: new Set(['b']), source: 'dev', relation: 'contains' },
  )
  expect([...visible.nodes.keys()]).toEqual(['a', 'c'])
  expect([...visible.edges.keys()]).toEqual(['c'])
  expect(edges.size).toBe(3)
})
it('wraps large fan-outs and preserves pinned positions without collisions', () => {
  const nodes = new Map(Array.from({ length: 501 }, (_, i) => [i, { id: i, x: 356, y: 54, pinned: i === 3 }]))
  const edges = new Map([...nodes.keys()].map((i) => [i, { from_id: 1, to_id: i }]))
  arrange({ nodes, edges }, 1)
  expect(nodes.get(3)).toMatchObject({ x: 356, y: 54 })
  const positions = [...nodes.values()]
  expect(new Set(positions.map((n) => n.x)).size).toBeGreaterThan(10)
  expect(
    positions.some((a) =>
      positions.some((b) => a !== b && Math.abs(a.x - b.x) < 204 && Math.abs(a.y - b.y) < 68),
    ),
  ).toBe(false)
})

it('separates group transfers from document snippets and explains evidence limits', () => {
  expect(transferIntent('Một Incident chuyển từ nhóm A sang nhóm B rồi quay lại sau 12 phút?'))
    .toEqual({ table: 'incident', field: 'assignment_group' })
  expect(transferIntent('Chuyển từ nhóm A sang nhóm B')).toBeUndefined()
  expect(transferIntent('Số Incident của nhóm B')).toBeUndefined()
  expect(excerptTitle({ kind: 'section', name: 'Previous heading', excerpt: 'Next title\n======\nText' }))
    .toBe('Next title')
  const result = { truncated: true, stop_reason: 'visit_limit' }
  expect(warning({ ...result, ticket: 't', items: [{}, {}, {}, {}] })).toContain('4 trích đoạn')
  expect(warning(result)).toContain('giới hạn duyệt đồ thị')
})

it('does not treat the Vietnamese pronoun tôi as a table selector and resolves both journal fields', () => {
  const question = 'Tôi định tạo một Business Rule trên Incident để tự động sao chép toàn bộ Work Notes sang Additional Comments mỗi khi ticket được cập nhật.'
  expect(ruleIntent(question)).toEqual({ table: 'incident' })
  expect(ruleIntent('Tôi định tạo một Business Rule')).toBeUndefined()
  expect(ruleIntent('Toi muon tao Business Rule tren bang u_request')).toEqual({table:'u_request'})
  for (const parse of [fieldIntent, apiFieldIntent]) {
    expect(parse(question)).toEqual({table:'incident',field:'work_notes',fields:['work_notes','comments']})
    expect(parse('Business Rule trên Incident đọc Additional Comments')).toEqual({table:'incident',field:'comments'})
    expect(parse('Business Rule trên Incident đọc work_notes')).toEqual({table:'incident',field:'work_notes'})
  }
})
