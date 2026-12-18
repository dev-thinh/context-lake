import { mkdir, readFile, writeFile, rename, mkdtemp, rm } from 'node:fs/promises'
import type { Graph } from '../src/graph/visibility.ts'

export function devBundle(graph: Graph) {
  const kinds: Record<string, string> = { table: 'Bảng', field: 'Trường', business_rule: 'Business Rule' }
  const sorted = [...graph.nodes].sort(
    (a, b) =>
      Number(b.kind === 'table') - Number(a.kind === 'table') ||
      String(a.label).localeCompare(String(b.label)),
  )
  if (
    graph.limited ||
    sorted.length > 100 ||
    graph.edges.length > 200 ||
    !sorted.length ||
    sorted.some((n) => n.private || !Object.hasOwn(kinds, n.kind))
  )
    throw Error('unsupported_graph')
  const ids = new Map(sorted.map((n, i) => [n.id, 'n' + i]))
  const nodes = sorted.map((n, i) => ({
    id: 'n' + i,
    name: n.label || kinds[n.kind],
    kind: n.kind === 'table' ? 'Thực thể' : n.kind === 'field' ? 'Mục' : 'Bản ghi',
    source: 'ServiceNow DEV',
    ref: 'DEV · ' + kinds[n.kind],
    description:
      n.kind === 'table'
        ? 'Các Business Rule bên dưới áp dụng cho bảng này. Chọn một rule để xem quan hệ.'
        : n.kind === 'field'
          ? 'Trường từ sys_dictionary. Chỉ hiện liên kết khi xác định được bảng khai báo.'
          : 'Business Rule áp dụng cho incident. Bản xem chỉ chứa metadata, không chứa mã script.',
  }))
  const edges = graph.edges.map((e) => {
    const a = ids.get(e.from),
      b = ids.get(e.to)
    if (!a || !b || e.private || !['applies_to', 'defines'].includes(e.relation)) throw Error('invalid_edge')
    return {
      a,
      b,
      type: e.relation,
      proof:
        e.relation === 'applies_to' ? 'sys_script.collection = incident' : 'sys_dictionary.name = incident',
    }
  })
  return { nodes, edges }
}

export async function exportDevGraph(graph: Graph) {
  const data = JSON.stringify(devBundle(graph))
  const template = await readFile(new URL('../Graph-Explorer.html', import.meta.url), 'utf8')
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  // Never interpolate untrusted labels as HTML or executable script.
  const literal = JSON.stringify(data).replaceAll('<', '\\u003c')
  const load = `<script>
  const snapshotText=${literal};
  ingest([{name:'DEV.json',size:snapshotText.length,text:async()=>snapshotText}]).then(()=>{
    if(!G.nodes.length)return;
    const rules=G.nodes.filter(n=>n.kind==='Bản ghi');
    const rows=Math.ceil(rules.length/4);
    rules.forEach((n,i)=>{
      const side=i%2===0?-1:1;
      n.x=side*(245+Math.floor(i/(2*rows))*280);
      n.y=(Math.floor(i/2)%rows-(rows-1)/2)*116;
    });
    G.nodes.filter(n=>n.kind==='Mục').forEach((n,i)=>{n.x=0;n.y=-(rows-1)*58+i*116});
    G.nodes[0].x=0;G.nodes[0].y=0;
    refresh();
  });
  </script>`
  const html = template
    .replaceAll('Đồ thị dữ liệu', 'ServiceNow DEV · ' + stamp)
    .replace('</body>', () => load + '\n</body>')
  const dir = '.local-graphs'
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = await mkdtemp(dir + '/dev-')
  try {
    for (const [ext, contents] of [
      ['html', html],
      ['json', data],
    ]) {
      const file = '/DEV.' + ext
      await writeFile(tmp + file, contents, { mode: 0o600 })
      await rename(tmp + file, dir + file)
    }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
  console.log('Open .local-graphs/DEV.html')
}
