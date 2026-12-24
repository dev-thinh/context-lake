import { explorerHtml } from './explorer-html.ts'
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises'
import type { Graph } from '../src/graph/visibility.ts'
import { randomUUID } from 'node:crypto'

export async function itsmHtml(graph: Graph) {
  if (graph.limited || !graph.nodes.length || graph.nodes.some((n) => n.private))
    throw Error('unsupported_graph')
  const ids = new Map(graph.nodes.map((n, i) => [n.id, 's' + i]))
  const counts = new Map<string, number>()
  for (const gap of graph.gaps) counts.set(gap.owner, (counts.get(gap.owner) ?? 0) + 1)
  const nodes = graph.nodes
    .map((n) => {
      const type = n.kind.replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase())
      const status = n.active == null ? '' : n.active ? ' · Đang bật' : ' · Đã tắt'
      const gaps = counts.get(n.id)
      return {
        id: ids.get(n.id),
        type: n.kind,
        name: n.label || type,
        kind: n.kind === 'table' ? 'Thực thể' : n.kind === 'field' ? 'Mục' : 'Bản ghi',
        source: 'ServiceNow DEV',
        ref: 'DEV · ' + type + status,
        description: gaps
          ? gaps + ' vị trí chưa phân giải được trong phạm vi này.'
          : 'Chọn một cạnh để xem quan hệ và bằng chứng.',
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
  const edges = graph.edges.map((e) => {
    const a = ids.get(e.from),
      b = ids.get(e.to)
    if (!a || !b || e.private || !e.evidence.length) throw Error('invalid_edge')
    const proof = e.evidence
      .map((p) => {
        const location = p.locator.split('#').slice(1).join(' · ').split('@')[0]
        return (location || e.method) + (p.inheritance?.length ? ' · kế thừa' : '')
      })
      .join(' · ')
    return { a, b, type: e.relation, proof }
  })
  const [template, script] = await Promise.all(
    [explorerHtml(), readFile(new URL('../explorer/itsm.js', import.meta.url), 'utf8')],
  )
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  const data = JSON.stringify({ nodes, edges }).replaceAll('<', '\\u003c')
  return template
    .replaceAll('Đồ thị dữ liệu', 'ServiceNow ITSM DEV · ' + stamp)
    .replace('</body>', () => '<script>\n' + script + '\nopenItsm(' + data + ')\n</script>\n</body>')
}

export async function render(graph: Graph) {
  const html = await itsmHtml(graph)
  await mkdir('.local-graphs', { recursive: true, mode: 0o700 })
  const tmp = '.local-graphs/' + randomUUID()
  await writeFile(tmp, html, { mode: 0o600, flag: 'wx' })
  await rename(tmp, '.local-graphs/ITSM-DEV.html')
}
