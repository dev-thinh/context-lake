import { randomUUID } from 'node:crypto'
import { adapter, profile, type Instance } from './adapter.ts'
import { ensure } from '../validation.ts'
import type { Wire } from './client.ts'
import type { Checkpoint, Target } from '../../sources/contract.ts'
import { normalizeBatch, type Change } from '../../resources/normalize.ts'

// Test-only transport. This filter never participates in production inventory or delete reconciliation.
const scope = [
  ['sys_db_object', 'name=incident', ['name', 'label']],
  ['sys_dictionary', 'nameINincident,task^element=priority', ['name', 'element']],
  ['sys_script', 'collection=incident', ['name', 'collection']],
] as const
export type Sample = { partition: string; fields: string[]; mode: 'initial' | 'delta'; changes: Change[] }
export async function checkPdi(
  origin: string,
  username: string,
  password: string,
  wire: Wire,
  consume?: (sample: Sample) => void,
) {
  ensure(username && !username.includes(':') && password, 'auth')
  const Authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
  const tenant = randomUUID(),
    connection = randomUUID(),
    domain = randomUUID(),
    sourceId = randomUUID()
  const signal = AbortSignal.timeout(90000)
  let requests = 0,
    bytes = 0
  const report = []
  for (const [partition, filter, extra] of scope) {
    const fields = ['sys_id', 'sys_updated_on', ...extra]
    const instance: Instance = {
      origin,
      tenant,
      connection,
      domain,
      version: '1',
      addresses: [],
      container: origin,
      ref: 'test',
      rules: [{ partition, fields, canary: '' }],
      readers: {},
      delta: true,
      validUntil: new Date(Date.now() + 120000).toISOString(),
    }
    const target: Target = {
      tenantId: tenant,
      sourceId,
      epoch: '1',
      connectionId: connection,
      configVersion: '1',
      accessDomainId: domain,
      partition,
      fields,
      scopeDigest: randomUUID(),
      filterVersion: 'none',
      maxRows: 2000,
      maxBytes: 1024 * 1024,
      signal,
      deadlineMs: Date.now() + 90000,
    }
    const { connector } = adapter(
      instance,
      async (path, abort, cap) => {
        const url = new URL(path, origin)
        ensure(url.origin === origin && url.pathname === '/api/now/table/' + partition)
        const params = url.searchParams
        ensure(params.get('sysparm_fields') === fields.join(',') && ++requests <= 60, 'budget')
        params.set('sysparm_query', filter + '^' + params.get('sysparm_query'))
        const res = await wire(
          url.pathname + url.search,
          { Authorization },
          undefined,
          abort,
          Math.min(cap, 8 * 1024 * 1024 - bytes),
        )
        bytes += res.bytes ?? Buffer.byteLength(JSON.stringify(res.data))
        ensure(bytes < 8 * 1024 * 1024, 'budget')
        ensure(res.status === 200, res.status === 401 ? 'auth' : 'forbidden')
        const result = (res.data as { result: Record<string, unknown>[] })?.result
        ensure(Array.isArray(result) && res.count !== undefined && res.count <= target.maxRows)
        return { result, count: res.count }
      },
      'test',
    )
    let from: Checkpoint | undefined
    const counts: number[] = []
    for (const mode of ['initial', 'delta'] as const) {
      const window = await connector.begin(target, mode, from)
      const seen = new Set<string>()
      const changes: Change[] = []
      let page: string | undefined
      for (;;) {
        const p = await connector.scan(target, { window, mode, from, page })
        const batch = normalizeBatch(p.rows, profile(instance, target, Date.now()))
        ensure(!batch.faults.length)
        for (const c of batch.changes) {
          ensure(c.op === 'upsert' && !seen.has(c.key.externalId))
          const f = c.fields
          ensure(
            partition === 'sys_db_object'
              ? f.name === 'incident'
              : partition === 'sys_dictionary'
                ? (f.name === 'incident' || f.name === 'task') && f.element === 'priority'
                : f.collection === 'incident',
            'scope_changed',
          )
          seen.add(c.key.externalId)
          changes.push(c)
        }
        if (p.state === 'complete') {
          from = p.checkpoint
          break
        }
        ensure(p.state === 'more', 'incomplete')
        page = p.nextPage
      }
      if (mode === 'initial' && partition !== 'sys_script') ensure(seen.size > 0, 'incomplete')
      counts.push(seen.size)
      consume?.({ partition, fields, mode, changes })
    }
    report.push({ partition, initial: counts[0], delta: counts[1] })
  }
  return { requests, bytes, report }
}
