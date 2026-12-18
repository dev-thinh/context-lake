const assert = require('node:assert/strict');
const G = require('../explorer/graph.js');
assert.equal(G.nodes.length, 0);
assert.equal(G.edges.length, 0);
const a = {
   name: 'one.md',
   text: '# Alpha\n## Gate\nSee [Beta](two.md) and [[incident.priority]].',
};
const b = { name: 'two.md', text: '# Beta\nHello.' };
const c = {
   name: 'fields.json',
   text: JSON.stringify({
      result: [{ name: 'incident', element: 'priority', sys_id: 'aa' }],
   }),
};
G.load([a]);
assert.equal(G.nodes.length, 3);
assert.equal(G.edges.length, 2);
G.load([a, b, c]);
assert.equal(G.nodes.length, 6);
assert.equal(G.edges.filter((e) => e.type === 'references').length, 2);
assert.ok(G.nodes.every((n) => n.source && n.ref));
assert.deepEqual(G.route('n0', 'n5', G.edges), ['n0', 'n1', 'n2', 'n5']);
const visible = G.slice(['Tài liệu', 'Mục'], G.edges);
assert.ok(visible.edges.every((e) => !['n5'].includes(e.b)));
assert.ok(G.connect('n0', 'n5', []).private);
assert.equal(G.connect('n0', 'n0', []), null);
assert.equal(G.connect('n0', 'bad', []), null);
assert.throws(() => G.load([a, a]));
assert.throws(() => G.load([{ name: 'oops.json', text: '{' }]));
assert.equal(G.nodes.length, 6);
G.load([
   {
      name: 'g.json',
      text: JSON.stringify({
         nodes: [
            { id: 'a', name: 'A' },
            { id: 'b', name: 'B' },
         ],
         edges: [{ a: 'a', b: 'b', type: 'writes', proof: 'L2' }],
      }),
   },
]);
assert.equal(G.edges[0].type, 'writes');
assert.throws(() =>
   G.load([
      { name: 'huge.json', text: JSON.stringify(Array(101).fill({ a: 1 })) },
   ]),
);
G.load([]);
assert.equal(G.nodes.length + G.edges.length, 0);
console.log(
   'PASS empty, Markdown hierarchy, local references, JSON records, graph bundle, limits, atomic import, clear',
);
