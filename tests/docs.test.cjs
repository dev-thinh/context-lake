const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const root=path.join(__dirname,'..')
const files=['README.md',...fs.readdirSync(path.join(root,'docs'),{recursive:true}).filter(f=>f.endsWith('.md')).map(f=>path.join('docs',f))]
let links=0,examples=0
const tasks=new Map()
const read=f=>fs.readFileSync(path.join(root,'docs',f),'utf8')
for(const file of files){
 const full=path.join(root,file),s=fs.readFileSync(full,'utf8')
 assert.match(s,/^# /,file)
 assert.ok(!s.includes('\uFFFD'),file)
 assert.equal((s.match(/^```/gm)||[]).length%2,0,file)
 for(const [,json] of s.matchAll(/```json\r?\n([\s\S]*?)```/g)){JSON.parse(json);examples++}
 for(const [,link] of s.replace(/`[^`\n]*`/g,'').matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)){
  if(/^https?:|^#/.test(link))continue
  assert.ok(fs.existsSync(path.resolve(path.dirname(full),link.split('#')[0])),file+' -> '+link)
  links++
 }
 for (const [key,body] of s.split(/^### (?=P\d-\d\d )/m).slice(1).map(t=>[t.slice(0,5),t])){
   assert.ok(!tasks.has(key), 'duplicate '+key)
   assert.equal(path.basename(file),key.slice(0,2)+'.md',key)
   for(const field of ['Phụ trách','Phụ thuộc','Tệp dự kiến'])assert.ok(body.includes(field),key+' missing '+field)
   assert.match(body,/^- \[[ x]\] /m,key+' missing checklist')
   tasks.set(key,body)
 }
 let prev=0
 for(const line of s.split(/\r?\n/)){
    const cols=line.startsWith('|')&&line.endsWith('|')?line.replace(/\x60[^\x60]*\x60/g,'').replace(/\\\|/g,'').split('|').length:0
    if(cols&&prev)assert.equal(cols,prev,file+' '+line.slice(0,60))
    prev=cols
 }
}
const gates=read('engineering/testing.md'),spec=read('archive/specification.md'),roadmap=read('archive/phases/README.md')
const cases=[...gates.matchAll(/^\| (G\d\.\d+) \| ([^|]+)/gm)]
assert.equal(cases.length,34)
assert.equal(new Set(cases.map(c=>c[1])).size,34)
const fr=[...spec.matchAll(/^\| (FR\d\d) \|.*\| (G\d) \|$/gm)]
assert.equal(fr.length,18)
for(const [,key,gate] of fr)assert.ok(cases.some(c=>c[1].startsWith(gate+'.')&&c[2].includes(key)),key+' missing in '+gate)
for(const [i,n] of [6,5,6,7,5,5,13,4,6].entries()){
 const phase='P'+i
 const plan=read('archive/phases/'+phase+'.md')
 assert.ok(roadmap.includes('('+phase+'.md)')&&plan.includes('## G'+i+' ·'),phase)
 for(let j=1;j<=n;j++){
  const key=phase+'-'+String(j).padStart(2,'0')
  assert.ok(tasks.has(key),key)
  const deps=tasks.get(key).split('\n').find(l=>l.includes('Phụ thuộc'))
  for(const dep of deps.match(/P\d-\d\d/g)||[])assert.ok(tasks.has(dep)&&dep<key,key+' depends on '+dep)
 }
}
assert.equal(tasks.size,57)
console.log('PASS',files.length,'documents,',links,'local links,',examples,'JSON examples,',tasks.size,'tasks,',fr.length,'requirements,',cases.length,'acceptance cases')
