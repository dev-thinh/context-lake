import { it,expect } from 'vitest'
import {mkdir,writeFile} from 'node:fs/promises'
import {database,ids} from '../fixtures/payments.ts'
import {fixture} from '../p5/fixture.ts'
import {query} from '../../src/retrieval/service.ts'

if(!process.env.LAKE_BENCH?.startsWith('lake-bench-') || !process.env.TEST_DATABASE_URL?.endsWith('/lake_bench')) throw Error('Use node scripts/bench-browse.ts')
const databaseClient=database()
const size=Number(process.env.BENCH_SIZE ?? 100000)
const runs=Number(process.env.BENCH_RUNS ?? 5)
const timeout=Number(process.env.BENCH_TIMEOUT_MS ?? 60000)
const actor={actorId:ids.a,tenantId:ids.t1,admin:false}
type Result={snapshot_id:string;items:{id:string;count:number;excerpt:string}[];path:string[];edges:{to_id:string}[];next_cursor:string}
it('measures real SQL projections and rejects unauthorized resources',async()=>{
  if(!Number.isInteger(size)||size<20||size>1000000||!Number.isInteger(runs)||runs<1||runs>100||
    !Number.isInteger(timeout)||timeout<100||timeout>600000) throw Error('Invalid benchmark parameters')
  const db=databaseClient()
  const start=performance.now()
  await db.query('set local enable_seqscan=off')
  const {write,s}=await fixture(db)
  await write([{id:'1',title:'Oceanneedle'}])
  await db.query('reset role')
  // Generate a binary tree with every tenth node denied to actor A.
  await db.exec(`
    create temporary table bench as
    select i,tenant_id,source_id,epoch,
      case when i=1 then resource_id else gen_random_uuid() end r,
      case when i=1 then version_id else gen_random_uuid() end v,
      case when i=1 then 'Oceanneedle' when i%10=0 then 'Hiddenneedle '||i else 'Ticket '||i end title,
      'incident/'||i||'#title' locator
    from lake.resource_versions cross join generate_series(1,${size}) i;
    analyze bench;
    insert into lake.resources(tenant_id,source_id,epoch,resource_id,kind,external_id,last_seen_revision)
      select tenant_id,source_id,epoch,r,'ticket',i::text,1 from bench where i>1;
    analyze lake.resources;
    insert into lake.resource_acl
      select b.tenant_id,b.source_id,b.epoch,b.r,1,a.state,a.verified_until,
        case when i%10=0 then a.readers - '${ids.a}' else a.readers end,a.policy_digest
      from bench b cross join lake.resource_acl a where i>1;
    analyze lake.resource_acl;
    insert into lake.resource_versions
      select b.tenant_id,b.source_id,b.epoch,b.r,b.v,a.native_version,1,null,'live',
        sha256(convert_to(title,'UTF8')),a.metadata_hash,a.link_hash,sha256(convert_to(title,'UTF8')),a.acl_hash,1,
        a.observed_at,a.evidence||jsonb_build_object('locator',b.locator,'externalId',i::text),null,
        jsonb_build_object('title',title)
      from bench b cross join lake.resource_versions a where i>1;
    analyze lake.resource_versions;
    insert into lake.graph_versions
      select b.tenant_id,b.source_id,b.epoch,b.r,b.v,a.extractor,false,true,b.locator,a.code_fields
      from bench b cross join lake.graph_versions a where i>1;
    analyze lake.graph_versions;
    insert into lake.chunks(tenant_id,source_id,epoch,resource_id,version_id,field_name,ordinal,
      body,input_hash,token_count,billable,parser,locator,parent,start_offset,end_offset,tokens)
      select b.tenant_id,b.source_id,b.epoch,b.r,b.v,'title',0,title,encode(sha256(convert_to(title,'UTF8')),'hex'),
      2,2,a.parser,b.locator||'@0-'||length(title),'incident/'||i,0,length(title),to_tsvector('simple',title)
      from bench b cross join lake.chunks a where i>1;
    insert into lake.graph_terms select tenant_id,source_id,epoch,r,v,'bench/'||i,array['title'] from bench;
    analyze lake.graph_terms;
    analyze lake.resource_versions;
    insert into lake.graph_refs select tenant_id,source_id,epoch,r,v,'parent',array['title'],'local','bench/'||(i/2),
      'references','structure',locator,true from bench where i>1;
    reset enable_seqscan;
    analyze;
  `)
  for(const table of ['resources','resource_versions','resource_acl','graph_versions','chunks','graph_refs','local_edges']){
    const count=(await db.query('select count(*)::int n from lake.'+table)).rows[0].n
    expect(count,table).toBe(size-Number(['graph_refs','local_edges'].includes(table)))
  }
  const [root,left,,leaf,,,,,,hidden]=(await db.query<{r:string}>('select r from bench order by i limit 10')).rows.map(r=>r.r)
  const setupMs=Math.round(performance.now()-start)
  console.log({size,setupMs})
  await mkdir('artifacts/bench',{recursive:true})
  await db.query('set local role lake_control')
  await db.query('set local statement_timeout='+timeout)
  const context={workspace_id:ids.payments,include_personal:false,sources:[{source_id:s.sourceId,mode:'latest'}],freshness:{mode:'cached'}}
  const resolve=async()=>await query(db,actor,'/contexts/resolve',context) as Result
  const resolveStart=performance.now()
  const {snapshot_id}=await resolve()
  const resolveMs=Math.round(performance.now()-resolveStart)
  const call=async(path:string,body:Record<string,unknown>)=>await query(db,actor,path,{snapshot_id,max_tokens:8000,...body}) as Result
  const checks:Record<string,()=>Promise<void>>={
    resolveAgain:async()=>{
      const next=await resolve()
      expect(next.snapshot_id).toBeTruthy()
      expect(next.snapshot_id).not.toBe(snapshot_id)
    },
    exact:async()=>{
      const result=await call('/search',{mode:'ranked',query:root})
      expect(result.items).toHaveLength(1)
      expect(result.items[0]).toMatchObject({id:root,excerpt:'Oceanneedle'})
    },
    overview:async()=>expect((await call('/overview',{})).items[0].count).toBe(size-Math.floor(size/10)),
    list:async()=>{
      const page=await call('/search',{mode:'list',metadata_only:true,limit:12})
      expect(page.items).toHaveLength(12)
      expect(page.next_cursor).toBeTruthy()
      expect(page.items.map(i=>i.id)).not.toContain(hidden)
    },
    search:async()=>{
      const result=await call('/search',{mode:'ranked',query:'Oceanneedle'})
      expect(result.items[0]).toMatchObject({id:root,excerpt:'Oceanneedle'})
    },
    expand:async()=>{
      const result=await call('/graph/expand',{root_ids:[root],direction:'out',limit_edges:10})
      expect(result.edges).toHaveLength(2)
      expect(result.edges.map(e=>e.to_id)).toContain(left)
    },
    path:async()=>{
      const result=await call('/graph/path',{from_id:root,to_id:leaf,direction:'out',max_hops:2})
      expect(result.path).toEqual([root,left,leaf])
    },
  }
  await expect(call('/inspect',{resource_ids:[hidden]})).rejects.toThrow('NOT_FOUND')
  expect((await call('/search',{mode:'ranked',query:'Hiddenneedle'})).items).toEqual([])
  const timings:Record<string,unknown>={}
  for(const [name,check] of Object.entries(checks)){
    const samples:number[]=[]
    for(let i=0;i<=runs;i++){
      await db.query('savepoint attempt')
      const t=performance.now()
      try {
        await check()
      } catch(e) {
        if((e as {code?:string}).code!=='57014') throw e
        await db.query('rollback to savepoint attempt')
        timings[name]={timeoutAt:i,elapsedMs:Math.round(performance.now()-t),samples}
        break
      }
      samples.push(Math.round(performance.now()-t))
      await db.query('release savepoint attempt')
      if(!i) console.log(name,'first',samples[0])
    }
    const warm=samples.slice(1).sort((a,b)=>a-b)
    const quantile=(p:number)=>warm[Math.ceil(p*runs)-1]
    timings[name] ??= {first:samples[0],p50:quantile(.5),p95:quantile(.95),p99:quantile(.99),warm}
    console.log(name,timings[name])
    await writeFile('artifacts/bench/browse-'+size+'.json',JSON.stringify({size,runs,timeout,setupMs,resolveMs,timings},null,2))
  }
  expect(Object.values(timings).filter(t=>'timeoutAt' in (t as object)), 'Timed out operations').toEqual([])
})
