'use strict'
const LakeGraph=(()=>{
const nodes=[],edges=[]
const valid=id=>nodes.some(n=>n.id===id)
const clean=s=>String(s??'').trim()
const norm=s=>clean(s).normalize('NFC').toLowerCase()
function load(files){
 const next=[],links=[],aliases=new Map(),seen=new Set(),pending=[]
 function alias(label,id){
  const k=norm(label)
  if(!k)return
  if(!aliases.has(k))aliases.set(k,new Set())
  aliases.get(k).add(id)
 }
 function node(kind,name,source,ref,description=''){
  if(next.length>=100)throw Error('Tối đa 100 nút trong một phiên. Hãy chọn ít dữ liệu hơn.')
  const id='n'+next.length
  const n={id,name:clean(name).slice(0,160)||source,kind,source,ref:clean(ref).slice(0,260),description:clean(description)}
  next.push(n);alias(n.name,id)
  return n
 }
 function edge(a,b,type,proof,soft=false){
  if(!a||!b||a===b)throw Error('Cạnh cần hai ID khác nhau có trong tệp.')
  if(links.length>=200)throw Error('Vượt giới hạn 200 cạnh. Hãy thu nhỏ dữ liệu.')
  links.push({a,b,type:clean(type).slice(0,50)||'references',proof:clean(proof).slice(0,500),soft:!!soft})
 }
 for(const {name,text} of files){
  if(seen.has(norm(name)))throw Error('Tên tệp đã tồn tại. Đổi tên hoặc xóa phiên trước.')
  seen.add(norm(name))
  if(!text.trim())throw Error('Tệp trống: '+name)
  if(/\.json$/i.test(name)){
   let d
   try{d=JSON.parse(text)}catch{throw Error('JSON không hợp lệ: '+name)}
   if(Array.isArray(d?.nodes)&&Array.isArray(d?.edges)){
    const ids=new Map()
    for(const item of d.nodes){
     if(!clean(item?.id)||ids.has(item.id))throw Error('ID nút thiếu hoặc trùng trong '+name)
     const kind=['Tài liệu','Mục','Bản ghi','Thực thể'].includes(item.kind)?item.kind:'Thực thể'
     const n=node(kind,item.name||item.id,clean(item.source)||name,item.ref||name,item.description)
     ids.set(item.id,n.id)
    }
    for(const e of d.edges)edge(ids.get(e.a),ids.get(e.b),e.type,e.proof||name,e.soft)
    continue
   }
   const rows=Array.isArray(d)?d:Array.isArray(d?.result)?d.result:[d]
   if(!rows.length)throw Error('Tệp không có bản ghi: '+name)
   for(const [i,r] of rows.entries()){
    if(!r||typeof r!=='object'||Array.isArray(r))throw Error('Mỗi bản ghi phải là một object.')
    const title=r.name&&r.element?r.name+'.'+r.element:r.title||r.name||r.number||r.sys_id||r.id||name+' #'+(i+1)
    const n=node('Bản ghi',title,name,name+' · #'+(i+1),JSON.stringify(r,null,2))
    alias(r.sys_id,n.id);alias(r.id,n.id)
   }
   continue
  }
  if(!/\.(md|txt)$/i.test(name))throw Error('Chỉ hỗ trợ .md, .txt và .json')
  const root=node('Tài liệu',name,name,name),stack=[{level:0,n:root}]
  let current=root,fence=''
  for(const [i,line] of text.split(/\r?\n/).entries()){
   const marker=line.match(/^\s*(`{3,}|~{3,})/)?.[1]
   if(marker){if(!fence)fence=marker;else if(marker.startsWith(fence))fence='';continue}
   if(fence)continue
   const h=/\.md$/i.test(name)&&line.match(/^(#{1,6})\s+(.+)/)
   if(h){
    while(stack.at(-1).level>=h[1].length)stack.pop()
    current=node('Mục',h[2],name,name+' · L'+(i+1))
    edge(stack.at(-1).n.id,current.id,'contains',current.ref)
    stack.push({level:h[1].length,n:current})
    continue
   }
   current.description+=line+'\n'
   for(const m of line.matchAll(/\[\[([^\]\n]{1,240})\]\]|\[[^\]\n]{0,240}\]\(([^)\n]{1,240})\)/g)){
    const target=(m[1]||m[2]).replace(/^\.\//,'').split('#')[0]
    if(pending.length>=2000)throw Error('Quá nhiều tham chiếu để xử lý trong phiên này.')
    pending.push({a:current.id,target,proof:name+' · L'+(i+1)+' · '+m[0]})
   }
  }
 }
 let unresolved=0
 for(const p of pending){
  const hits=aliases.get(norm(p.target))
  if(hits?.size===1&&!hits.has(p.a))edge(p.a,[...hits][0],'references',p.proof)
  else unresolved++
 }
 // Spread connected content without inferring new relationships.
 const cols=Math.ceil(Math.sqrt(next.length))
 next.forEach((n,i)=>{
  const j=Math.floor(i/cols),k=i%cols
  n.x=k*235+(j%2)*52;n.y=j*168
 })
 if(links.length){
  const index=new Map(next.map(n=>[n.id,n]))
  for(let step=0;step<110;step++){
   const motion=next.map(()=>[0,0])
   for(let i=0;i<next.length;i++)for(let j=i+1;j<next.length;j++){
    const a=next[i],b=next[j],dx=a.x-b.x,dy=(a.y-b.y)*1.55
    const d=Math.max(1,Math.hypot(dx,dy))
    const k=Math.max(0,225-d)*0.18/d+2400/(d*d*d)
    motion[i][0]+=dx*k;motion[j][0]-=dx*k
    motion[i][1]+=dy*k;motion[j][1]-=dy*k
   }
   for(const e of links){
    const a=index.get(e.a),b=index.get(e.b),dx=a.x-b.x,dy=a.y-b.y
    const d=Math.max(1,Math.hypot(dx,dy))
    const k=Math.max(0,d-200)*0.075/d
    const i=Number(e.a.slice(1)),j=Number(e.b.slice(1))
    motion[i][0]-=dx*k;motion[j][0]+=dx*k
    motion[i][1]-=dy*k;motion[j][1]+=dy*k
   }
   next.forEach((n,i)=>{
    const cap=16*(1-step/110)
    n.x+=Math.max(-cap,Math.min(cap,motion[i][0]))
    n.y+=Math.max(-cap,Math.min(cap,motion[i][1]))
   })
  }
 }
 nodes.splice(0,nodes.length,...next);edges.splice(0,edges.length,...links)
 return unresolved
}
function slice(kinds,links){
 const visible=nodes.filter(n=>kinds.includes(n.kind)),ids=new Set(visible.map(n=>n.id))
 return {nodes:visible,edges:links.filter(e=>ids.has(e.a)&&ids.has(e.b))}
}
function connect(a,b,links){
 if(!valid(a)||!valid(b)||a===b||links.some(e=>e.private&&e.a===a&&e.b===b))return null
 return {a,b,type:'my_link',proof:'Liên kết riêng trong phiên',private:true}
}
function route(from,to,links){
 if(!valid(from)||!valid(to))return []
 const seen=new Set([from]),q=[[from]]
 for(const p of q){
  const id=p.at(-1)
  if(id===to)return p
  for(const {a,b} of links){
   const next=a===id?b:b===id?a:null
   if(next&&!seen.has(next)){q.push([...p,next]);seen.add(next)}
  }
 }
 return []
}
return {nodes,edges,slice,connect,load,route}
})()
if(typeof module!=='undefined')module.exports=LakeGraph
