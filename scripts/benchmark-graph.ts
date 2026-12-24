// Read-only incident benchmark. Accept an optional source ID and expected sys_ids.
// Only print counts and timing. No PDI credentials, scripts, names or snapshots.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { countBodyTokens } from '../src/chunking/tokenizer.ts'
const config = JSON.parse(readFileSync(new URL('../.mcp.json', import.meta.url), 'utf8')).mcpServers[
  'context-lake'
]
const child = spawn(config.command, config.args, { stdio: ['pipe', 'pipe', 'inherit'] })
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
const start = performance.now()
let id = 0,
  bytes = 0,
  tokens = 0
const timer = setTimeout(() => child.kill(), 120000)
function send(data: object) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
}
async function rpc(method: string, params: object) {
  send({ method, params, id: ++id })
  const line = await lines.next()
  if (line.done) throw Error('MCP_STOPPED')
  const reply = JSON.parse(line.value)
  if (reply.id !== id || reply.error) throw Error('MCP_PROTOCOL_ERROR')
  const result = reply.result
  if (result.isError) {
    const reason = result.content[0].text
    throw Error(/^[A-Z_]+$/.test(reason) ? reason : 'MCP_FAILED')
  }
  if (method === 'initialize') return
  const text = result.content[0].text
  tokens += countBodyTokens(text)
  bytes += Buffer.byteLength(text)
  return result.structuredContent
}
const tool = (name: string, args: object = {}) => rpc('tools/call', { name: 'lake_' + name, arguments: args })
try {
  const [source_id, ...expected] = process.argv.slice(2)
  if (expected.some((x) => !/^[a-f0-9]{32}$/.test(x))) throw Error('INVALID_EXPECTED_SYS_ID')
  await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'benchmark', version: '1' },
  })
  send({ method: 'notifications/initialized' })
  const catalog = await tool('catalog')
  const selected = catalog.sources.filter(
    (s: { source_id: string }) => !source_id || s.source_id === source_id,
  )
  if (selected.length !== 1) throw Error('SELECT_ONE_AUTHORIZED_SOURCE')
  const { snapshot_id } = await tool('open', {
    source_id: selected[0].source_id,
    workspace_id: selected[0].workspace_id,
  })
  const params = {
    snapshot_id,
    table: 'incident',
    fields: process.env.LAKE_BENCHMARK_FIELDS?.split(',') ?? ['assignment_group', 'assigned_to'],
    depth: 3,
    operation: 'update',
  }
  const r = await tool('analyze_impact', params)
  const reasons = new Set<string>(r.reasons)
  let offset = r.next_offset
  let pages = 1
  while (offset != null) {
    if (offset !== r.objects.length || pages >= 100) throw Error('INVALID_PAGE')
    const page = await tool('analyze_impact', { ...params, offset })
    if (!page.objects.length || page.revision !== r.revision) throw Error('INVALID_PAGE')
    r.objects.push(...page.objects)
    for (const reason of page.reasons) reasons.add(reason)
    offset = page.next_offset
    pages++
  }
  reasons.delete('objects:next_page')
  const matched = r.objects.filter(
    (row: { kind: string; distance: number }) => row.kind === 'business_rule' && row.distance === 1,
  )
  const actual = new Set(
    matched.map((row: { values?: { sys_id?: string } }) => row.values?.sys_id).filter(Boolean),
  )
  const truth = new Set(expected)
  const hits = [...truth].filter((sysId) => actual.has(sysId)).length
  const exact =
    truth.size === hits && actual.size === hits && matched.length === hits && r.counts.matched === hits
  console.log(
    JSON.stringify(
      {
        revision: r.revision,
        ...r.counts,
        returned: matched.length,
        unique_sys_ids: actual.size,
        pages,
        partial: reasons.size > 0,
        reasons: [...reasons],
        tool_calls: id - 1,
        elapsed_ms: Math.round(performance.now() - start),
        text_bytes: bytes,
        text_e5_tokens: tokens,
        first_page: r.metrics,
        ...(truth.size ? { expected: truth.size, hits, exact } : {}),
      },
      null,
      2,
    ),
  )
  if (
    !matched.length ||
    matched.length !== actual.size ||
    matched.length !== r.counts.matched ||
    (truth.size && !exact)
  )
    process.exitCode = 1
} catch (error) {
  const reason = error instanceof Error ? error.message : ''
  console.error(
    reason === 'CHECK_SOURCE_AND_PDI_ACCESS'
      ? 'Nguồn bị chặn. Xác minh quyền đọc trong Context Lake trước khi đo.'
      : /^[A-Z_]+$/.test(reason)
        ? reason
        : 'BENCHMARK_FAILED',
  )
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  child.stdin.end()
}
