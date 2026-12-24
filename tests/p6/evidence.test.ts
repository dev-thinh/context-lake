import { it, expect } from 'vitest'
import { database, ids } from '../fixtures/payments.ts'
import { fixture } from '../p5/fixture.ts'
import { query } from '../../src/retrieval/service.ts'
import { countIntent, evidence, verifyPassages } from '../../src/context/evidence.ts'
import { loadSnapshot } from '../../src/context/resolve.ts'
import { contract, validateResponse } from '../../src/http/validate.ts'
import { rpc } from '../../src/mcp/tools.ts'
import { countBodyTokens } from '../../src/chunking/tokenizer.ts'

const db = database()
const actor = { tenantId: ids.t1, actorId: ids.a, admin: false }

it('never drops a source or table qualifier from a count request', () => {
  expect(countIntent('Có bao nhiêu Business Rule đang bật?')).toEqual({ kind: 'business_rule', active: true })
  expect(countIntent('How many active business rules?')).toEqual({ kind: 'business_rule', active: true })
  expect(countIntent('Có bao nhiêu Business Rule đang bật cho incident?')).toBeUndefined()
})

it('uses authorized passages for REST and MCP and binds the ordered text to question and pin', async () => {
  const q = db()
  const { s, write } = await fixture(q)
  await write([{ id: 'item', title: 'Payment 81', script: 'Only Finance approves Payment 81.' }])
  await q.query('set local role lake_control')
  const resolve = async () => {
    const { snapshot_id } = await query(q, actor, '/contexts/resolve', {
      workspace_id: ids.payments, include_personal: false, freshness: { mode: 'cached' },
      sources: [{ source_id: s.sourceId, mode: 'latest' }],
    }) as { snapshot_id: string }
    return loadSnapshot(q, actor, snapshot_id)
  }
  const pin = await resolve()
  await expect(evidence(q,pin,{question:'thay đổi assignment group trên incident thì có ảnh hưởng gì'}))
    .resolves.toMatchObject({items:[]})
  const question = 'Payment'
  const args = { snapshot_id: pin.snapshot_id, question, max_tokens: 1400 }
  const result = await query(q, actor, '/evidence', args) as {
    items: { id: string; excerpt: string }[]; ticket: string
  }
  validateResponse(contract('POST','/evidence'), 200, result)
  expect(countBodyTokens(JSON.stringify(result))).toBeLessThanOrEqual(1400)
  const passages = result.items.map(i => i.excerpt)
  expect(passages).toContain('Only Finance approves Payment 81.')
  expect(passages).toContain('Payment 81')
  const input = { ticket: result.ticket, question, passages }
  verifyPassages(pin, input)
  for (const change of [{ question: 'Other' }, { passages: ['Forged'] }, { passages: passages.toReversed() }])
    expect(() => verifyPassages(pin, { ...input, ...change })).toThrow('INVALID_REQUEST')
  const other = await resolve()
  expect(() => verifyPassages(other, input)).toThrow('INVALID_REQUEST')
  const tool = await rpc({ id: 1, jsonrpc: '2.0', method: 'tools/call',
    params: { name: 'lake_evidence', arguments: args } }, (path, body) => query(q, actor, path, body))
  expect(tool).toMatchObject({ result: { structuredContent: result } })
  await expect(evidence(q,pin,{ question, resource_ids: [ids.b] })).rejects.toThrow('NOT_FOUND')
  const aggregate = await evidence(q,pin,{ question: 'Có bao nhiêu bảng?' })
  expect(aggregate).toMatchObject({ aggregate: { kind: 'table', count: 0 } })
  validateResponse(contract('POST','/evidence'), 200, aggregate)
})

it('avoids unchanged full projections but invalidates graph cursors on mapping changes', async () => {
  const q = db()
  const { s, create } = await fixture(q)
  const other = await create([ids.a])
  await q.query('set local role lake_control')
  const input = {
    workspace_id: ids.payments, include_personal: false, freshness: { mode:'cached' },
    sources:[s,other.s].map(src => ({ source_id:src.sourceId, mode:'latest' })),
  }
  const { snapshot_id } = await query(q, actor, '/contexts/resolve', input) as { snapshot_id:string }
  const again = async (expected: number) => {
    let projections = 0
    const pin = await query({query(sql, args) {
      if (sql.includes('projection_summary(')) projections++
      return q.query(sql,args)
    }}, actor, '/contexts/resolve', input) as { snapshot_id:string }
    expect(pin.snapshot_id).not.toBe(snapshot_id)
    expect(projections).toBe(expected)
  }
  await again(0)
  await loadSnapshot({query(sql, args) {
    expect(sql).not.toContain('projection_summary(')
    return q.query(sql,args)
  }}, actor, snapshot_id)
  await q.query('reset role')
  await q.query("insert into lake.graph_mappings values ($1,$2,1,$3,1,'test')",[ids.t1,s.sourceId,other.s.sourceId])
  await q.query('set local role lake_control')
  await expect(loadSnapshot(q,actor,snapshot_id)).rejects.toThrow('SNAPSHOT_INVALIDATED')
  await again(1)
})
