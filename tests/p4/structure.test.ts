import { it, expect, afterEach } from 'vitest'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { database, seed, ids, scope, external, connection } from '../fixtures/payments.ts'
import { admit, processFile } from '../../src/documents/upload.ts'
import { snapshot } from '../../src/graph/visibility.ts'
import { path, impact } from '../../src/graph/traverse.ts'
import { rebuild } from '../../src/graph/rebuild.ts'
import { fieldRuleHits } from '../../src/context/fieldImpact.ts'
import { management } from '../../src/http/management.ts'
import { tableRules } from '../../src/retrieval/browse.ts'
import { analyzeTable } from '../../src/retrieval/tableAnalysis.ts'
import type {Snapshot} from '../../src/context/resolve.ts'
import {contract,validateResponse} from '../../src/http/validate.ts'
import { localStore } from '../../src/storage/local.ts'
import { registerSource } from '../../src/sources/registry.ts'
import { publish, head, type Item } from '../../src/publish/commit.ts'
import { normalizeBatch } from '../../src/resources/normalize.ts'
import { setAccess } from '../../src/resources/access.ts'
import type { Transaction } from '../../src/sync/scan.ts'
import { profile, type Instance } from '../../src/connectors/servicenow/adapter.ts'
import { target } from '../fixtures/provider.ts'

const db = database()
let root = ''
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})
async function setup() {
  const q = db()
  await seed(q)
  root = await mkdtemp('/tmp/p4-')
  const store = localStore(root)
  const tx: Transaction = async (fn) => {
    await scope(q)
    return fn(q)
  }
  const read = async (personal = true, actor = ids.a) => {
    await scope(q, ids.t1, actor, 'lake_api')
    return snapshot(q, ids.payments, personal)
  }
  let n = 0
  const file = async (name: string, text: string, doc?: string, match?: string) => {
    await scope(q)
    await q.query('set local role lake_control')
    const bytes = Buffer.from(text)
    const job = await admit(
      q,
      root,
      { key: 'op' + ++n, size: bytes.length, doc, match, remove: !text },
      async () => ({ name, title: name, bytes }),
    )
    expect((await processFile(tx, root))?.state).toBe('complete')
    return job.document_id
  }
  return { q, store, read, file }
}

it('G4.1 late file, private links, duplicate targets, rollback, JSON and last delete', async () => {
  const { q, read, file, store } = await setup()
  expect((await read()).nodes).toEqual([])
  const a = await file(
    'a.md',
    '# Test\n[B](b.md) and [B again](b.md)\n[web](https://example.com) [invalid](../b.md)',
  )
  const initial = await read()
  expect(initial.nodes).toHaveLength(2)
  expect(initial.edges.map((e) => e.relation)).toEqual(['contains'])
  const start = initial.nodes.find((n) => n.kind === 'section')!
  const b = await file('b.md', 'only content')
  const g = await read()
  expect(g.edges).toHaveLength(3)
  expect(g.edges.find((e) => e.relation === 'references')?.evidence).toHaveLength(2)
  expect(path(g, start.id, b, { personal: true }).status).toBe('found')
  expect(path(g, b, start.id, { direction: 'in', personal: true }).status).toBe('found')
  expect((await read(false)).nodes).toHaveLength(0)
  expect((await read(true, ids.b)).nodes).toHaveLength(0)
  const other = await file('b.md', 'another')
  expect((await read()).edges.some((e) => e.relation === 'references')).toBe(false)
  await scope(q)
  expect(
    (await q.query("select distinct state from lake.graph_resolution where namespace='file'")).rows,
  ).toEqual([{ state: 'ambiguous' }])
  await file('b.md', '', other, '1')
  expect(await read()).toEqual(g)
  const s = { sourceId: start.source, epoch: '1' }
  await scope(q)
  await expect(rebuild(q, s, '1', store, AbortSignal.abort())).rejects.toThrow()
  expect(await read()).toEqual(g)
  await scope(q)
  await rebuild(q, s, '1', store)
  expect(await read()).toEqual(g)
  await file('b.md', '', b, '1')
  expect(await read()).toEqual(initial)
  await file('a.md', '', a, '1')
  expect((await read()).nodes).toEqual([])
  const json = await file(
    'records.json',
    '{"nodes":[{"id":"a"},{"id":"b"}],"edges":[{"source":"a","target":"b"}]}',
  )
  const records = await read()
  expect(records.edges.map((e) => e.evidence[0].locator).sort()).toEqual(['/edges/0', '/nodes/0', '/nodes/1'])
  await file('records.json', '', json, '1')
  expect((await read()).edges).toEqual([])
})

const rules = [
  { partition: 'sys_db_object', fields: ['sys_id', 'sys_updated_on', 'name', 'super_class'] },
  { partition: 'sys_dictionary', fields: ['sys_id', 'sys_updated_on', 'name', 'element'] },
  {
    partition: 'sys_script',
    fields: ['sys_id', 'sys_updated_on', 'name', 'collection', 'script', 'condition','filter_condition','template'],
  },
]
const validUntil = '2099-01-01T00:00:00Z'
it('G4.3–4 separates DEV/TEST, checks script and target ACL, version changes, replay and reconstruction', async () => {
  const { q, file, read, store } = await setup()
  const instance = async (containerId: string, connectionId: string) => {
    await scope(q)
    const sourceId = await registerSource(q, { ...external, containerId, connectionId, selection: rules })
    await q.query('reset role')
    await q.query("update lake.sources set status='active' where source_id=$1", [sourceId])
    for (const actor of [ids.a, ids.b])
      await q.query('insert into lake.source_grants values ($1,$2,$3,$4)', [
        ids.t1,
        ids.payments,
        sourceId,
        actor,
      ])
    await scope(q)
    const s = { sourceId, epoch: '1' }
    const item = (part: number, id: string, extra: Record<string, string>, remove = false): Item => {
      const { partition, fields } = rules[part]
      const t = target({
        tenantId: ids.t1,
        connectionId,
        configVersion: '1',
        accessDomainId: ids.domain,
        partition,
        sourceId,
        fields,
        filterVersion: 'none',
      })
      const i = {
        rules: rules.map((r) => ({ ...r, canary: 'a'.repeat(32), allowCode: true })),
        tenant: ids.t1,
        connection: connectionId,
        version: '1',
        domain: ids.domain,
        validUntil,
      } as Instance
      const p = profile(i, t, Date.now())
      const sys_id = id.repeat(32),
        externalId = partition + '/' + sys_id
      const key = { externalId, kind: p.kind },
        proof = { nativeVersion: 'v1', locator: externalId, observedAt: new Date(p.now).toISOString() }
      const data = remove
        ? { op: 'delete', key, proof, deletionProof: 'confirmed' }
        : {
            op: 'upsert',
            key,
            fields: { sys_id, sys_updated_on: '2026-01-01 00:00:00', name: 'incident', ...extra },
            proof,
            access: { policyRef: ids.domain, version: '1', validUntil },
          }
      const batch = normalizeBatch([data], { ...p, verifyDelete: () => true })
      expect(batch.faults).toEqual([])
      return {
        change: {
          ...batch.changes[0],
          binding: {
            ...s,
            tenantId: ids.t1,
            connectionId,
            configVersion: '1',
            accessDomainId: ids.domain,
            complete: true,
          },
        },
        policy: {
          state: 'verified',
          validUntil,
          readers: { [ids.a]: fields, [ids.b]: fields.filter((k) => k !== 'script') },
        },
      }
    }
    const write = async (base: string, items: Item[]) => {
      await scope(q)
      return publish(q, s, base, 'op' + base, items, store)
    }
    const rule = (script: string) => item(2, 'd', { collection: 'incident', script, name: 'update' })
    await write('0', [
      item(0, 'a', {}),
      item(1, 'b', { element: 'priority' }),
      item(1, 'c', { element: 'impact' }),
      rule('current.priority=current.impact;current.priority=1'),
    ])
    return { s, write, rule, item }
  }
  const dev = await instance('DEV', ids.cn)
  await connection(q, ids.cn2, ids.domain, 'TEST')
  const test = await instance('TEST', ids.cn2)
  const guide = await file(
    'guide.md',
    '[field](lake://mapped/field/incident.priority) [DEV](lake://' +
      dev.s.sourceId +
      '/field/incident.priority)',
  )
  await q.query('reset role')
  await q.query('update lake.principals set administrator=true where principal_id=$1',[ids.a])
  await scope(q)
  await q.query('set local role lake_control')
  const actor = {tenantId:ids.t1,actorId:ids.a,admin:true}
  const mapping = {document_id:guide,target_source:dev.s.sourceId,target_epoch:'1',approval:'approved'}
  const change = (action:string, target_source=dev.s.sourceId) =>
    management(q,actor,'POST','/graph-mappings',{...mapping,target_source,action},{})
  await change('approve')
  const listed = await management(q,actor,'GET','/graph-mappings?document_id='+guide,{},{})
  validateResponse(contract('GET','/graph-mappings'),200,listed)
  expect(listed).toMatchObject({items:[{target_source:dev.s.sourceId}]})
  await change('revoke')
  expect(await management(q,actor,'GET','/graph-mappings?document_id='+guide,{},{})).toMatchObject({items:[]})
  await change('approve')
  await change('approve',test.s.sourceId)
  const g = await read()
  expect(g.edges.filter((e) => e.relation === 'defines')).toHaveLength(4)
  expect(g.edges.filter((e) => e.relation === 'references')).toHaveLength(1)
  const writes = g.edges.filter((e) => e.relation === 'writes')
  expect(writes).toHaveLength(2)
  const devIds = g.nodes.filter((n) => n.source === dev.s.sourceId).map((n) => n.id)
  const edge = writes.find((e) => devIds.includes(e.from))!
  const receiver = g.nodes.find((n) => n.kind === 'table' && n.source === dev.s.sourceId)!
  await scope(q)
  await q.query('savepoint receiver')
  await setAccess(q, { ...dev.s, resourceId: receiver.id }, { state: 'blocked' })
  expect((await read()).edges.some((e) => e.from === edge.from && e.method === 'ast')).toBe(false)
  await q.query('rollback to receiver')
  await q.query('insert into lake.source_epochs values ($1,$2,2)', [ids.t1, dev.s.sourceId])
  await expect(rebuild(q, dev.s, '1', store)).rejects.toThrow('stale_revision')
  // DEV no longer competes with TEST for the mapped alias once its epoch expires.
  const remaining = (await read()).edges.filter((e) => e.relation === 'references')
  expect(remaining).toHaveLength(1)
  expect(devIds).not.toContain(remaining[0].to)
  await q.query('rollback to receiver')
  await q.query('reset role')
  await q.query("update lake.connections set probe_hash='test' where connection_id=$1", [ids.cn])
  await q.query(
    `insert into lake.streams(tenant_id,source_id,epoch,connection_id,config_version,probe_hash,
    fingerprint,approved_by,interval_ms,next_due,reconcile_at) values($1,$2,1,$3,1,'test','fp',$4,60000,0,0)`,
    [ids.t1, dev.s.sourceId, ids.cn, ids.a],
  )
  for (const { partition } of rules)
    await q.query(
      `insert into lake.sync_parts(tenant_id,source_id,epoch,partition,fingerprint,coverage)
      values($1,$2,1,$3,'fp',$4)`,
      [ids.t1, dev.s.sourceId, partition, partition === 'sys_script' ? 'partial' : 'complete'],
    )
  const partial = await read(false)
  expect(partial.gaps.some((g) => g.reason === 'coverage')).toBe(true)
  expect(impact(partial, edge.to).status).toBe('incomplete')
  await q.query('rollback to receiver')
  expect(edge.evidence).toHaveLength(2)
  expect(devIds).toContain(edge.to)
  expect(impact(g, edge.to).nodes).toContain(edge.from)
  expect((await read(false, ids.b)).edges.some((e) => e.method === 'ast')).toBe(false)
  await scope(q)
  await rebuild(q, dev.s, '1', store)
  expect(await read()).toEqual(g)
  await dev.write('1', [dev.rule('\ncurrent.priority=1;')])
  const next = await read()
  expect(next.edges.find((e) => e.from === edge.from && e.relation === 'writes')?.evidence).toHaveLength(1)
  expect(next.edges.some((e) => e.from === edge.from && e.relation === 'reads')).toBe(false)
  expect(await dev.write('1', [])).toBe('2')
  await scope(q)
  await setAccess(
    q,
    { ...dev.s, resourceId: edge.to },
    { state: 'verified', validUntil, readers: { [ids.a]: ['name'] } },
  )
  expect(
    (await read()).edges.some((e) => e.to === edge.to && ['writes', 'references'].includes(e.relation)),
  ).toBe(false)
  await dev.write('2', [dev.item(1, 'b', { element: 'renamed' })])
  expect((await read()).edges.some((e) => e.from === edge.from && e.relation === 'writes')).toBe(false)
  await dev.write('3', [dev.item(1, 'b', {}, true), dev.item(1, 'e', { element: 'priority' })])
  const final = await read()
  expect(final.nodes.some((n) => n.id === edge.to)).toBe(false)
  expect(final.edges.find((e) => e.from === edge.from && e.relation === 'writes')?.to).toBeTruthy()
  expect(final.nodes.find((n) => n.id === guide)?.revision).toBe('1')
  await scope(q)
  expect(await head(q, test.s)).toBe('1')
  await rebuild(q, dev.s, '4', store)
  expect(await read()).toEqual(final)
  // A field defined only by task is accessible through the visible extends chain.
  await dev.write('4', [
    dev.item(0, 'a', { super_class: 'f'.repeat(32) }),
    dev.item(0, 'f', { name: 'task' }),
    dev.item(1, '1', { name: 'task', element: 'state' }),
    dev.rule("current.setValue('state',1);current.update()"),
  ])
  const inherited = await read()
  const state = inherited.nodes.find((n) => n.label === 'task.state')!
  const derived = inherited.edges.find((e) => e.from === edge.from && e.to === state.id)
  expect(derived?.relation).toBe('writes')
  expect(derived?.evidence[0].inheritance).toHaveLength(1)
  await scope(q)
  await q.query('savepoint filter_only')
  await q.query('set local role lake_control')
  const previousAnalysis = await analyzeTable(q,{
    workspace_id:ids.payments,snapshot_id:'previous',warnings:[],
    sources:[{source_id:dev.s.sourceId,epoch:'1',published_revision:'5'}],
  } as unknown as Snapshot,{table:'incident',fields:['state']})
  expect(previousAnalysis.audit).toContainEqual(expect.objectContaining({reason:'possible_self_update'}))
  await scope(q)
  const declarative=dev.item(2,'d',{name:'Filter only',collection:'incident',filter_condition:'stateISNOTEMPTY^EQ',template:'priority=1^EQ'})
  declarative.policy={state:'verified',validUntil,readers:{
    [ids.a]:['collection','name','filter_condition','template'],[ids.b]:['collection','name']}}
  await dev.write('5',[declarative])
  const projected=await read()
  await scope(q)
  await q.query('set local role lake_control')
  const pin=JSON.stringify([{source_id:dev.s.sourceId,epoch:'1',published_revision:'6'}])
  const focus=await q.query("select item from lake.table_analysis($1,$2,'incident')",[ids.payments,pin])
  expect(focus.rows.map(r=>r.item)).toContainEqual({resolved:state.id,name:'task.state'})
  const context={workspace_id:ids.payments,snapshot_id:'example',sources:JSON.parse(pin),warnings:[]} as unknown as Snapshot
  const result=await analyzeTable(q,context,{table:'incident',fields:['state'],scenarios:[{current:{state:'1'}}]})
  validateResponse(contract('POST','/graph/analyze'),200,result)
  expect(result.counts.matched).toBe(1)
  expect(result.objects[0].evaluations[0].filter).toBe(true)
  expect(result.objects[0].links.map(e=>e.field)).toContain('task.state')
  expect(result.objects[0].links.map(e=>e.field)).toContain('incident.priority')
  expect((await tableRules(q,context,{table:'incident'})).items.some(o=>o.id===edge.from)).toBe(true)
  expect(await fieldRuleHits(q,context,{table:'task',field:'state'})).toEqual([]) // active is hidden
  const parent = await analyzeTable(q,context,{table:'task',fields:['state']})
  expect(parent.objects).toContainEqual(expect.objectContaining({id:edge.from,descendant:true}))
  expect(parent.counts.applicable).toBe(0)
  const exact = await analyzeTable(q,context,{table:'task',fields:['state'],include_descendants:false})
  expect(exact.objects.some(o => o.id === edge.from)).toBe(false)
  const baseline={...context,sources:context.sources.map(n=>({...n,published_revision:'5'}))}
  const difference=await analyzeTable(q,context,{table:'incident',fields:['state']},baseline)
  expect(difference.changes?.changed).toBe(1)
  const restrictedHistory = await analyzeTable(q,baseline,{table:'incident',fields:['state']})
  expect(restrictedHistory.audit.some(entry=>entry.reason==='possible_self_update')).toBe(false)
  const windowRows=await q.query("select item from lake.graph_window($1,$2,$3,1,null)",[ids.payments,pin,[state.id]])
  expect(windowRows.rows.map(r=>r.item)).toContainEqual(expect.objectContaining({to:state.id,relation:'reads'}))
  const links=projected.edges.filter(e=>e.from===edge.from && e.method==='ast')
  expect(links.map(e=>e.relation).sort()).toEqual(['reads','writes'])
  expect(links.find(e=>e.to===state.id)?.evidence[0].locator).toContain('#filter_condition@')
  expect((await read(false,ids.b)).edges.some(e=>e.from===edge.from && e.method==='ast')).toBe(false)
  await scope(q)
  await rebuild(q,dev.s,'6',store,undefined,'business_rule')
  expect(await read()).toEqual(projected)
  await q.query('rollback to filter_only')
  const child = inherited.nodes.find((n) => n.label === 'incident' && n.source === dev.s.sourceId)!
  await scope(q)
  await setAccess(
    q,
    { ...dev.s, resourceId: child.id },
    { state: 'verified', validUntil, readers: { [ids.a]: ['name'] } },
  )
  expect((await read()).edges.some((e) => e.from === edge.from && e.to === state.id)).toBe(false)
  // Same bytes and version, but one more script field is now readable.
  const multi = () =>
    dev.item(2, 'd', {
      collection: 'incident',
      name: 'update',
      script: 'current.priority=1',
      condition: 'current.impact == 2',
    })
  const restricted = multi()
  restricted.policy = {
    state: 'verified',
    validUntil,
    readers: { [ids.a]: ['collection', 'script', 'name'] },
  }
  await dev.write('5', [restricted])
  const before = await read()
  const astRelations = (graph: typeof before) =>
    graph.edges
      .filter((e) => e.from === edge.from && e.method === 'ast')
      .map((e) => e.relation)
      .sort()
  expect(astRelations(before)).toEqual(['writes'])
  await dev.write('6', [multi()])
  const expanded = await read()
  expect(astRelations(expanded)).toEqual(['reads', 'writes'])
  expect(expanded.nodes.find((n) => n.id === edge.from)?.version).toBe(
    before.nodes.find((n) => n.id === edge.from)?.version,
  )
  await scope(q)
  await rebuild(q, dev.s, '7', store)
  await rebuild(q, dev.s, '7', store, undefined, 'graph', true)
  expect(await read()).toEqual(expanded)
  await dev.write('7', [restricted])
  expect(astRelations(await read())).toEqual(['writes'])
  await mkdir('artifacts/p4', { recursive: true })
  await writeFile(
    'artifacts/p4/graph.json',
    JSON.stringify(
      {
        initial: g,
        removed: g.edges.filter((e) => !next.edges.some((n) => n.id === e.id)),
        final,
        rebuildMatched: true,
      },
      null,
      2,
    ),
  )
}, 30000)

it('G4.1 and G4.4 preserve line evidence from external Markdown and roll back a corrupt rebuild', async () => {
  const { q, read, file, store } = await setup()
  const a = await file(
    'large.md',
    '# Intro\nFirst section\n# Details\n' + 'x'.repeat(5000) + '\n[Guide](guide.md)',
  )
  const initial = await read()
  expect(initial.nodes).toHaveLength(3)
  expect(initial.gaps).toHaveLength(1)
  expect(initial.gaps[0].locator).toMatch(/#L5:1$/)
  const b = await file('guide.md', 'Guide')
  const graph = await read()
  expect(path(graph, a, b, { personal: true }).status).toBe('found')
  const source = { sourceId: graph.nodes.find((n) => n.id === a)!.source, epoch: '1' }
  await scope(q)
  await expect(rebuild(q, source, '1', { ...store, get: async () => Buffer.from('bad') })).rejects.toThrow(
    'digest_mismatch',
  )
  expect(await read()).toEqual(graph)
  await scope(q)
  await rebuild(q, source, '1', store)
  expect(await read()).toEqual(graph)
  await file('guide.md', '', b, '1')
  await file('large.md', '', a, '1')
  const record = await file('isolated.json', '[{"id":"only"}]')
  const isolated = await read()
  expect(isolated.nodes).toHaveLength(2)
  expect(isolated.edges.map((e) => e.evidence[0].locator)).toEqual(['/0'])
  await file('isolated.json', '', record, '1')
  expect(await read()).toEqual({ nodes: [], edges: [], gaps: [], limited: false })
})
