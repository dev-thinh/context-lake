import { randomUUID } from 'node:crypto'
import { normalizeBatch } from '../../src/resources/normalize.ts'
import { publish } from '../../src/publish/commit.ts'
import { profile, upsert } from '../fixtures/resource-pages.ts'
import { contentDigest } from '../../src/storage/contract.ts'
import { countBodyTokens } from '../../src/chunking/tokenizer.ts'
import { it, expect } from 'vitest'
import { database, ids, scope } from '../fixtures/payments.ts'
import { fixture } from '../p5/fixture.ts'
import { query } from '../../src/retrieval/service.ts'
import { management } from '../../src/http/management.ts'
import { authorized } from '../../src/auth/authorize.ts'
import { validateResponse, contract } from '../../src/http/validate.ts'
import { matchPriority, type Hit } from '../../src/retrieval/pinned.ts'

const db = database()

it('projects the same published fields across workspaces without granting writes or crossing tenants', async () => {
  const q = db()
  const { s, write } = await fixture(q, 1)
  await write([{ id: 'item', title: 'Shared title', script: 'publishedCode()' }])
  const request = {
    workspace_id: ids.payments, include_personal: false, freshness: { mode: 'cached' },
    sources: [{ source_id: s.sourceId, mode: 'latest' }],
  }
  await q.query("set local lake.shared_read='on'")
  const reader = async (actorId: string, tenantId = ids.t1) => {
    await scope(q, tenantId, actorId)
    await q.query('set local role lake_control')
    const actor = { tenantId, actorId, admin: false }
    const { snapshot_id } = await query(q, actor, '/contexts/resolve', request) as {snapshot_id:string}
    const response = await query(q, actor, '/search', { snapshot_id, query: 'publishedCode', mode: 'ranked' }) as {items:{id:string}[]}
    expect(response.items).toHaveLength(1)
    const id = response.items[0].id
    const inspected = await query(q, actor, '/inspect', {
      snapshot_id, resource_ids: [id.toUpperCase(), ids.domain2], allow_partial: true,
    })
    validateResponse(contract('POST', '/inspect'), 200, inspected)
    expect(inspected).toMatchObject({
      nodes: [{ id, excerpt: 'publishedCode()' }], warnings: [{code:'UNRESOLVED_IDS'}], truncated: true,
    })
    return id
  }
  const original = await reader(ids.a)
  expect(await reader(ids.c)).toBe(original)
  const actor = { tenantId: ids.t1, actorId: ids.c, admin: false }
  const list = (route: string) => management(q, actor, 'GET', route, {}, {})
  expect(await list('/grants')).toMatchObject({items: [{principal_id:ids.c,scope_id:s.sourceId,action:'read'}]})
  expect(await list('/sources')).toMatchObject({items: [{source_id:s.sourceId,status:'active'}]})
  expect(await authorized(q, { workspace: ids.payments, source: s.sourceId, domain: ids.domain }, 'sync')).toBe(false)
  await expect(reader(ids.d, ids.t2)).rejects.toThrow('FORBIDDEN')
  await q.query('reset role')
  await q.query('update lake.principals set locked=true where principal_id=$1',[ids.c])
  await expect(reader(ids.c)).rejects.toThrow('FORBIDDEN')
})

it('ranks direct identity, exact technical names, aliases and prefixes before free text', () => {
  const score = (label: string, match: string) =>
    matchPriority({ node: { label, kind: 'table' }, match } as Hit, 'incident')
  const order = [score('other','id'),score('Incident','fts'),score('other','alias'),
    score('incident_task','fts'),score('other','fts')]
  expect(order).toEqual([6,5,3,1,0])
})

it('resolves uppercase sys_ids exactly and preserves the token budget with partial results', async () => {
  const q = db()
  const { s } = await fixture(q)
  await q.query('reset role')
  await q.query('update lake.sources set selection=$1 where source_id=$2', [
    JSON.stringify([{partition:'incident', fields:['title','sys_id','script']}]), s.sourceId,
  ])
  await scope(q)
  const sys = 'abcdef12'.repeat(4)
  const row = upsert('sys_script/' + sys)
  const { changes } = normalizeBatch([{...row, fields:{title:'Rule',sys_id:sys,script:'return true; '.repeat(500)}}],
    {...profile,fields:{...profile.fields,sys_id:{type:'id'}}})
  expect(changes).toHaveLength(1)
  await publish(q, s, '0', randomUUID(), [{
    change: changes[0],
    policy: { state: 'verified', validUntil: '2099-01-01T00:00:00Z', readers: {[ids.a]:['title','sys_id','script']} },
  }], {async put(_, bytes) {return contentDigest(bytes)}, async get() {throw Error('unexpected_read')}})
  await q.query('set local role lake_control')
  await q.query("set local lake.shared_read='on'")
  const actor = {tenantId:ids.t1, actorId:ids.a, admin:false}
  const { snapshot_id } = await query(q,actor,'/contexts/resolve',{
    workspace_id:ids.payments, include_personal:false, freshness:{mode:'cached'},
    sources:[{source_id:s.sourceId,mode:'latest'}],
  }) as {snapshot_id:string}
  const search = await query(q,actor,'/search',{snapshot_id, mode:'ranked',query:sys.toUpperCase()}) as {items:{id:string}[]}
  expect(search).toMatchObject({items:[{name:'Rule',match:'id'}]})
  const result = await query(q,actor,'/inspect',{snapshot_id,resource_ids:[sys.toUpperCase()],max_tokens:320})
  expect(result).toMatchObject({nodes:[{id:search.items[0].id}],stop_reason:'token_limit'})
  expect(countBodyTokens(JSON.stringify(result))).toBeLessThanOrEqual(320)
})
