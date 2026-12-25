import { it, expect } from 'vitest'
import { copilotSession } from '../../src/mcp/copilot.ts'

it('scopes Copilot to authorized ServiceNow sources and refuses arbitrary snapshots or writes', async () => {
  const calls: string[] = []
  let blocked = true
  const handle = copilotSession(async (route, body): Promise<Record<string, unknown>> => {
    calls.push(route)
    switch (route.split('?')[0]) {
      case '/session': return {actor_id:'owner'}
      case '/sources': return {items:[
        {source_id:'s',provider:'servicenow',status:blocked?'blocked':'active'},
        {source_id:'file',provider:'file',status:'active',name:'Private file'},
        {source_id:'other',provider:'servicenow',status:'active',name:'Other instance'},
      ]}
      case '/grants': return {items:['s','file','other'].map(id=>({
        action:'read', principal_id:id==='other'?'another':'owner', workspace_id:'w', scope_id:id,
      }))}
      case '/workspaces': return {items:[{workspace_id:'w'}]}
      case '/contexts/resolve':
        expect(body).toEqual({workspace_id:'w',sources:[{source_id:'s',mode:'latest'}],
          freshness:{mode:'cached'},include_personal:false})
        return {snapshot_id:'pin',expires_at:new Date(Date.now()+60000).toISOString(),sources:[{source_id:'s'}]}
      case '/graph/path': return {path:['a','b']}
      case '/graph/analyze': return {counts:{matched:1},source:body?.source_id,objects:[{id:'one',version:1,evidence:[{locator:'x'}]}]}
      case '/graph/expand': throw Error('SNAPSHOT_INVALIDATED')
      default: throw Error('unexpected call')
    }
  })
  const tool = (name:string, args:object={}) => handle({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'lake_'+name,arguments:args}})
  const list = JSON.stringify(await tool('catalog'))
  expect(list).not.toContain('Private file')
  expect(list).not.toContain('Other instance')
  expect(JSON.stringify(await tool('open'))).toContain('CHECK_SOURCE_AND_PDI_ACCESS')
  expect(calls).not.toContain('/contexts/resolve')
  blocked = false
  expect(JSON.stringify(await tool('open',{source_id:'file'}))).toContain('SOURCE_NOT_FOUND')
  expect(await tool('open',{include_personal:true})).toMatchObject({error:{code:-32602}})
  expect(await tool('delete')).toMatchObject({error:{code:-32602}})
  expect(JSON.stringify(await tool('open'))).toContain('pin')
  expect(JSON.stringify(await tool('overview',{snapshot_id:'private'}))).toContain('SNAPSHOT_EXPIRED')
  expect(JSON.stringify(await tool('analyze_impact',{snapshot_id:'private',table:'incident',fields:['assigned_to']}))).toContain('SNAPSHOT_EXPIRED')
  expect(await tool('analyze_impact',{snapshot_id:'pin',table:'incident',fields:['assigned_to','assigned_to']})).toMatchObject({error:{code:-32602}})
  expect(calls).not.toContain('/overview')
  const impact={snapshot_id:'pin',table:'incident',fields:['impact','priority']}
  expect(JSON.stringify(await tool('analyze_impact',{...impact,compare_snapshot_id:'forged'}))).toContain('SNAPSHOT_EXPIRED')
  expect(JSON.stringify(await tool('analyze_impact',{...impact,source_id:'file'}))).toContain('INVALID_SCOPE')
  expect(await tool('analyze_impact',impact)).toMatchObject({result:{structuredContent:{source:'s',counts:{matched:1}}}})
  expect(calls.filter(c=>c==='/graph/analyze')).toHaveLength(1)
  expect(await tool('analyze_impact',{...impact,reuse_evidence:true})).toMatchObject({result:{structuredContent:{reused_evidence:1}}})
  expect(calls.filter(c=>c==='/graph/analyze')).toHaveLength(2)
  expect(await tool('path',{snapshot_id:'pin',from_id:'a',to_id:'b'}))
    .toMatchObject({result:{structuredContent:{path:['a','b']}}})
  expect(JSON.stringify(await tool('expand',{snapshot_id:'pin',root_ids:['a']}))).toContain('SNAPSHOT_INVALIDATED')
})

it('normalizes inspect input and reuses only endpoint hints within a snapshot', async () => {
  let seq = 0
  const handle = copilotSession(async (path, args) => {
    switch (path.split('?')[0]) {
      case '/session': return {actor_id:'a'}
      case '/sources': return {items:[{provider:'servicenow',source_id:'s',status:'active'}]}
      case '/grants': return {items:[{action:'read',scope_id:'s',workspace_id:'w',principal_id:'a'}]}
      case '/workspaces': return {items:[{workspace_id:'w'}]}
      case '/contexts/resolve': return {snapshot_id:String(++seq),expires_at:new Date(Date.now()+60000).toISOString(),sources:[{source_id:'s'}]}
      case '/graph/expand': return {edges:[{id:'edge',from_id:'a',to_id:'b'}]}
      case '/inspect': return {args}
      default: throw Error('unexpected')
    }
  })
  const tool = (name:string, args:object={}) => handle({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'lake_'+name,arguments:args}})
  await tool('open')
  await tool('expand',{snapshot_id:'1',root_ids:['a']})
  await tool('open')
  for (const snapshot_id of ['1','2']) {
    const result = await tool('inspect',{snapshot_id,edge_ids:' edge ',max_tokens:12000,resource_ids:null})
    expect(result).toMatchObject({result:{isError:false,structuredContent:{args:{
      snapshot_id,edge_ids:['edge'],max_tokens:8000,allow_partial:true,
    }}}})
    expect(JSON.stringify(result).includes('endpoints')).toBe(snapshot_id==='1')
  }
})
