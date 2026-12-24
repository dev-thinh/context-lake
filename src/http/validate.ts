import { readFileSync } from 'node:fs'
import type { IncomingHttpHeaders } from 'node:http'
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'
import { createRequire } from 'node:module'

const spec = JSON.parse(readFileSync(new URL('../../docs/contracts/openapi.json', import.meta.url), 'utf8'))
const ajv = new Ajv2020({ strict: false, ownProperties: true })
createRequire(import.meta.url)('ajv-formats')(ajv)
const cache = new WeakMap<object, ValidateFunction>()
export function matches(schema: object, input: unknown) {
  let fn = cache.get(schema)
  if (!fn) {
    fn = ajv.compile({ ...schema, components: spec.components })
    cache.set(schema, fn)
  }
  return fn(input)
}
type Param = { name: string; in: string; required?: boolean; schema: { type: string } }
type Operation = {
  parameters?: Param[]
  responses: Record<string, any>
  requestBody?: { content: Record<string, { schema: object }> }
}
const paths = Object.keys(spec.paths).map((path) => ({
  path,
  pattern: new RegExp('^' + path.replace(/\{\w+\}/g, '([a-zA-Z0-9_-]{1,160})') + '$'),
}))
export function contract(method: string, path: string): Operation {
  const route = paths.find((r) => r.pattern.test(path))
  const op = route && spec.paths[route.path][method.toLowerCase()]
  if (!op || !op.responses) throw Error('NOT_FOUND')
  return op
}
export function validateRequest(
  op: Operation,
  body: Record<string, unknown>,
  headers: IncomingHttpHeaders,
  params: URLSearchParams,
) {
  const schema = op.requestBody?.content['application/json']?.schema
  if (schema ? !matches(schema, body) : Object.keys(body).length) throw Error('INVALID_REQUEST')
  const allowed = new Set<string>()
  for (const p of op.parameters ?? []) {
    if (p.in === 'path') continue
    if (p.in === 'query') allowed.add(p.name)
    const value = p.in === 'header' ? headers[p.name.toLowerCase()] : params.get(p.name)
    if (value == null && !p.required) continue
    const typed =
      p.schema.type === 'integer' && typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
    if (!matches(p.schema, typed)) throw Error(p.name === 'If-Match' ? 'VERSION_CONFLICT' : 'INVALID_REQUEST')
  }
  for (const name of params.keys())
    if (!allowed.has(name) || params.getAll(name).length !== 1) throw Error('INVALID_REQUEST')
}
export function validateResponse(op: Operation, status: number, data: unknown) {
  const response = op.responses[status]
  const schema = response?.content?.['application/json']?.schema
  if (!response || (schema && !matches(schema, JSON.parse(JSON.stringify(data)))))
    throw Error('INTERNAL_ERROR')
}
