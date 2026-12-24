import { describe, it, expect } from 'vitest'
import { contract, validateRequest, validateResponse } from '../../src/http/validate.ts'
import { rpc } from '../../src/mcp/tools.ts'
import { publicError } from '../../src/http/errors.ts'

describe('G6.3 OpenAPI and MCP', () => {
  it('rejects unknown fields, invalid pagination and conditional request errors', () => {
    const search = contract('POST', '/search')
    const valid = { snapshot_id: 's', mode: 'ranked', query: 'priority' }
    expect(() => validateRequest(search, valid, {}, new URLSearchParams())).not.toThrow()
    for (const obj of [
      { ...valid, unknown: true },
      { ...valid, limit: 101 },
      { ...valid, query: '' },
    ])
      expect(() => validateRequest(search, obj, {}, new URLSearchParams())).toThrow('INVALID_REQUEST')
    expect(() => validateResponse(search, 200, { ...valid, secret: 'do not leak' })).toThrow('INTERNAL_ERROR')
    const change = contract('PATCH', '/views/abc')
    expect(() =>
      validateRequest(
        change,
        { name: 'x', snapshot_id: 's', resource_ids: [] },
        { 'idempotency-key': 'foo' },
        new URLSearchParams(),
      ),
    ).toThrow('VERSION_CONFLICT')
    expect(() => contract('GET', '/search')).toThrow('NOT_FOUND')
    expect(() => validateRequest(contract('GET', '/views'), {}, {}, new URLSearchParams('limit=0'))).toThrow()
  })
  it('exposes only the read-only catalog and rejects mutation attempts before dispatch', async () => {
    const call = async () => {
      throw Error('unexpected_dispatch')
    }
    const envelope = { jsonrpc: '2.0', id: 1 }
    const list = await rpc({ ...envelope, method: 'tools/list' }, call)
    expect(JSON.stringify(list)).toContain('lake_overview')
    for (const name of ['delete', 'lake_search']) {
      const out = await rpc({ ...envelope, method: 'tools/call', params: { name, arguments: {} } }, call)
      expect(out).toMatchObject({ error: { code: -32602 } })
    }
    expect(JSON.stringify(publicError(Error('secret_value')))).not.toContain('secret_value')
    expect(publicError(Error('stale')).status).toBe(412)
  })
})
