// Run with linkedom 0.18.15 available to Node. No external service is used.
const { parseHTML } = require('linkedom');
const fs = require('node:fs'),
   vm = require('node:vm'),
   assert = require('node:assert/strict');
const read = (f) => fs.readFileSync(__dirname + '/../explorer/' + f, 'utf8');
const { document } = parseHTML(read('index.html'));
const $ = (id) => document.getElementById(id);
const storage = new Map();
const context = vm.createContext({
   document,
   window: {},
   innerWidth: 1440,
   console,
   setTimeout,
   clearTimeout,
   localStorage: {
      getItem: (k) => storage.get(k),
      setItem: (k, v) => storage.set(k, v),
   },
});
Object.defineProperties($('map'), {
   clientWidth: { value: 880 },
   clientHeight: { value: 830 },
});
$('modal').showModal = () => {};
$('map').setPointerCapture = () => {};
vm.runInContext(read('graph.js') + '\n' + read('app.js'), context);
const call = (code) => vm.runInContext(code, context);
const elem = (s) => document.querySelector(s);
const count = (s) => document.querySelectorAll(s).length;
async function run(){
assert.equal(count('.node'),0)
assert.equal($('empty').hidden,false)
assert.equal($('export').disabled,true)
const input=(name,text)=>({name,size:text.length,text:async()=>text})
await context.ingest([input('a.md','# Alpha\n[see](b.md)\n<img src="x" onerror="alert()">'),input('b.md','hello'),input('c.json','[{"name":"incident","element":"priority"}]')])
assert.equal($('empty').hidden,true)
assert.equal(count('.node'),4)
assert.equal(count('.edge'),2)
call("select('n1')")
assert.equal(count('#info img'),0)
assert.ok($('info').textContent.includes('<img'))
$('query').value='priority';$('query').oninput()
assert.equal(count('#matches .link'),1)
$('focus').onclick();assert.equal(count('.node'),3);$('focus').onclick()
$('note').value='private';$('note').oninput()
$('star').onclick()
assert.equal(count('#stars .link'),1)
assert.equal($('note').value,'private')
$('link').onclick()
Object.defineProperty($('target'),'value',{value:'n3',configurable:true})
$('confirm').onclick()
assert.equal(count('.edge'),3)
call('activate(document.querySelector(\'[data-e="2"]\'))')
$('remove').onclick()
assert.equal(count('.edge'),2)
$('path').onclick()
Object.defineProperty($('target'),'value',{value:'n2',configurable:true})
$('confirm').onclick()
assert.equal(call('path.join(",")'),'n1,n2')
$('notice').onclick()
const original=call('lookup("n1").x')
const target=elem('[data-id="n1"]')
$('map').onpointerdown({target,button:0,clientX:150,clientY:140})
$('map').onpointermove({clientX:180,clientY:180})
$('map').onpointerup()
assert.ok(call('state.pos.n1.x')>original)
$('reset').onclick()
assert.equal(call('state.pos.n1'),undefined)
$('sources').onchange({target:{value:'Bản ghi',checked:false}})
assert.equal(count('.node'),3)
$('all').onclick()
assert.equal(count('.node'),4)
$('plus').onclick();const big=call('scale');$('minus').onclick()
assert.ok(call('scale')<big)
context.confirm=()=>true
$('help').onclick();$('clear').onclick()
assert.equal(count('.node'),0)
assert.equal($('empty').hidden,false)
assert.equal(storage.size,0)
console.log('PASS explorer DOM: empty start, real import, escaping, search, filter, focus, notes, star, add/remove link, path, drag, reset, zoom, clear')
}
run().catch(e=>{console.error(e);process.exitCode=1})
