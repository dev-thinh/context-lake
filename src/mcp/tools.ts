import { readFileSync } from 'node:fs'
import { matches } from '../http/validate.ts'
type Body = Record<string, unknown>
export type Tool = {
  name: string
  inputSchema: object
  outputSchema?: object
  description?: string
  annotations?: object
}
const tools: Tool[] = JSON.parse(
  readFileSync(new URL('../../docs/contracts/mcp-tools.json', import.meta.url), 'utf8'),
).tools
const versions = ['2025-11-25', '2025-06-18', '2025-03-26']
export async function rpc(
  request: Body,
  call: (path: string, args: Body) => Promise<unknown>,
  catalog: Tool[] = tools,
) {
  const { method, id } = request
  const fail = (code: number, message: string) => ({
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message },
  })
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result })
  if (request.jsonrpc !== '2.0' || typeof method !== 'string') return fail(-32600, 'Invalid Request')
  if (id === undefined && method.startsWith('notifications/')) return null
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return fail(-32600, 'Invalid Request')
  const params = (request.params ?? {}) as Body
  if (method === 'initialize')
    return ok({
      protocolVersion: versions.includes(String(params.protocolVersion))
        ? params.protocolVersion
        : versions[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'context-lake', version: '1.0.0' },
    })
  if (method === 'ping') return ok({})
  if (method === 'tools/list') return ok({ tools: catalog })
  if (method !== 'tools/call') return fail(-32601, 'Method not found')
  const tool = catalog.find((t) => t.name === params.name)
  const supplied = params.arguments ?? {}
  let args = supplied
  if (args && typeof args === 'object' && !Array.isArray(args) && tool) {
    const normalized = { ...args } as Body
    const properties = (tool.inputSchema as { properties?: Record<string, { maximum?: number }> }).properties
    const ceiling = properties?.max_tokens?.maximum
    if (ceiling && Number.isSafeInteger(normalized.max_tokens) && Number(normalized.max_tokens) > ceiling)
      normalized.max_tokens = ceiling
    if (tool.name === 'lake_inspect') {
      normalized.allow_partial ??= true
      normalized.max_tokens ??= 6000
      for (const key of ['resource_ids', 'edge_ids', 'endpoints']) {
        if (normalized[key] == null) delete normalized[key]
        if (typeof normalized[key] === 'string') normalized[key] = [normalized[key]]
        const ids = normalized[key]
        if (Array.isArray(ids) && key !== 'endpoints')
          normalized[key] = [...new Set(ids.map(v => typeof v === 'string' ? v.trim() : v))]
      }
    }
    if (tool.name === 'lake_search' && normalized.query && !normalized.mode)
      normalized.mode = 'ranked'
    args = normalized
  }
  if (!tool) return fail(-32602, 'Invalid params')
  if (!matches(tool.inputSchema, args)) {
    const issues: string[] = []
    if (catalog !== tools && args && typeof args === 'object') {
      for (const [name, rule] of Object.entries(
        (
          tool.inputSchema as {
            properties?: Record<string, { maximum?: number; minimum?: number; type?: string }>
          }
        ).properties ?? {},
      )) {
        const value = (supplied as Body)[name]
        if (value === null) issues.push(name + ' must be ' + rule.type + ' or omitted if optional')
        if (typeof value === 'number' && rule.maximum !== undefined && value > rule.maximum)
          issues.push(name + ' maximum ' + rule.maximum)
        if (typeof value === 'number' && rule.minimum !== undefined && value < rule.minimum)
          issues.push(name + ' minimum ' + rule.minimum)
      }
    }
    return fail(-32602, ['Invalid params', ...issues].join('. '))
  }
  const data = await call('/' + tool.name.slice(5), args as Body)
  if (tool.outputSchema && !matches(tool.outputSchema, data)) throw Error('INTERNAL_ERROR')
  return ok({
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
    isError: false,
  })
}
