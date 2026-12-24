import type { PullConnector, Target, Row } from '../../sources/contract.ts'
import { ensure, instant, ConnectorError } from '../validation.ts'
import { hash } from '../../connections/manage.ts'
import { clean } from '../../documents/parse.ts'
import type { Field, Profile } from '../../resources/validate.ts'
import { profiles, withIncludes, scopedTransport } from './itsm.ts'
import { codeField, table } from './tables.ts'
import type { TokenCache } from './client.ts'

export type Rule = {
  partition: string
  fields: string[]
  canary: string
  itsm?: boolean
  estimatedRows?: number
  allowCode?: boolean
  extended?: boolean
}
export type Instance = {
  origin: string
  container: string
  domain: string
  tenant: string
  connection: string
  version: string
  ref: string
  addresses: string[]
  rules: Rule[]
  validUntil: string
  readers: Record<string, string[]>
  delta?: boolean
}
export const capabilities = {
  inventory: true,
  delta: false,
  events: false,
  historicalRead: false,
  explicitDeletes: false,
  verify: false,
  acl: 'approved_domain',
} as const
const id = /^[0-9a-f]{32}$/
const links: Record<string, string> = {
  super_class: 'extends',
  reference: 'references',
  collection: 'runs_on',
  sys_scope: 'belongs_to',
  table: 'targets',
  ui_policy: 'policy',
}
export function relation(part: string, field: string) {
  if (part === 'sys_dictionary' && field === 'name') return 'defined_on'
  return Object.hasOwn(links, field) ? links[field] : undefined
}
export function fieldsFor(i: Instance, t: Target) {
  const rule = i.rules.find((r) => r.partition === t.partition)
  ensure(
    rule &&
      t.fields.every((f) => rule.fields.includes(f)) &&
      t.filterVersion === (rule.itsm ? 'itsm-core' : 'none') &&
      t.tenantId === i.tenant &&
      t.accessDomainId === i.domain &&
      t.configVersion === i.version &&
      t.connectionId === i.connection,
    'scope_changed',
  )
  return table(t.partition, t.fields, rule.extended, rule.allowCode)
}
export function profile(i: Instance, t: Target, now: number): Profile {
  const schema = fieldsFor(i, t)
  const fields: Record<string, Field> = {}
  for (const name of t.fields) {
    const code = codeField(name)
    fields[name] = {
      type: code ? 'code' : 'text',
      storage: code ? 'object' : 'auto',
      alias: ['name', 'scope', 'label', 'api_name', 'element', 'column_label'].includes(name),
      link: !!relation(t.partition, name),
      semantic: !code && ['description', 'short_description', 'label'].includes(name),
    }
  }
  return {
    kind: schema.kind,
    partition: t.partition,
    now,
    fields,
    verifyAccess: (r) => r.access.policyRef === i.domain && r.access.validUntil === i.validUntil,
  }
}
function timestamp(value: string) {
  return value.slice(0, 19).replace('T', ' ')
}
function path(partition: string, fields: readonly string[], query: string, offset = 0, limit = 100) {
  const params = new URLSearchParams({
    sysparm_fields: fields.join(','),
    sysparm_display_value: 'false',
    sysparm_exclude_reference_link: 'true',
    sysparm_limit: String(limit),
    sysparm_offset: String(offset),
    sysparm_query: query,
  })
  return '/api/now/table/' + partition + '?' + params
}
export function values(record: Record<string, unknown>, fields: readonly string[]) {
  const result: Record<string, string | null> = {}
  for (const f of fields) {
    ensure(Object.hasOwn(record, f), 'forbidden')
    const value = record[f]
    const raw =
      value &&
      typeof value === 'object' &&
      ['reference', 'super_class', 'sys_scope', 'ui_policy', 'internal_type'].includes(f)
        ? (value as { value: string }).value
        : value
    ensure(raw === null || typeof raw === 'string' || typeof raw === 'boolean' || typeof raw === 'number')
    result[f] = raw === null ? null : String(raw)
    if (raw !== null)
      try {
        clean(String(raw))
      } catch {
        throw new ConnectorError('forbidden')
      }
  }
  ensure(id.test(result.sys_id ?? '') && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(result.sys_updated_on ?? ''))
  instant(result.sys_updated_on!.replace(' ', 'T') + 'Z')
  return result
}
export function adapter(
  i: Instance,
  get: ReturnType<TokenCache['client']>,
  secretVersion: string,
  now = Date.now,
  includes: string[] = [],
) {
  const grouped = includes.length
    ? scopedTransport(async (url, _headers, _body, signal, cap) => {
        const result = await get(url, signal, cap)
        return { status: 200, count: result.count, data: { result: result.result } }
      }, includes)
    : undefined
  const proof = hash([i, secretVersion])
  const known = new Map<string, string>()
  const independent = new Map<string, string>()
  let offset = 0,
    verify = false,
    total: number | undefined,
    last = ''
  const requireAccess = () => ensure(instant(i.validUntil) > now(), 'forbidden')
  async function canary(rule: Rule, signal: AbortSignal, cap: number) {
    requireAccess()
    table(rule.partition, rule.fields, rule.extended, rule.allowCode)
    if (rule.itsm) {
      const p = profiles.find((p) => p.partition === rule.partition)
      ensure(p, 'scope_changed')
      const query = rule.canary ? 'sys_id=' + rule.canary + '^' + p.query : p.query + '^ORDERBYsys_id'
      const reply = await get(path(rule.partition, rule.fields, query, 0, 1), signal, cap)
      ensure(
        reply.result.length
          ? p.matches(reply.result[0]) && id.test(String(reply.result[0].sys_id))
          : reply.count === 0,
        'forbidden',
      )
      return
    }
    ensure(id.test(rule.canary))
    const result = await get(path(rule.partition, rule.fields, 'sys_id=' + rule.canary, 0, 1), signal, cap)
    ensure(
      result.result.length === 1 && values(result.result[0], rule.fields).sys_id === rule.canary,
      'forbidden',
    )
  }
  const connector: PullConnector = {
    provider: 'servicenow',
    contractVersion: '1',
    capabilities: { ...capabilities, delta: i.delta === true },
    async probe(ctx) {
      ensure(
        ctx.tenantId === i.tenant &&
          ctx.accessDomainId === i.domain &&
          ctx.connectionId === i.connection &&
          ctx.configVersion === i.version &&
          i.rules.length > 0,
        'scope_changed',
      )
      await canary(i.rules[0], ctx.signal, ctx.maxBytes)
      return { containerId: i.container, scopeDigest: proof }
    },
    async *discover(ctx) {
      for (const r of i.rules) {
        try {
          await canary(r, ctx.signal, ctx.maxBytes)
        } catch (e) {
          if (!(e instanceof ConnectorError) || e.code !== 'forbidden') throw e
          yield { partition: r.partition, fields: [], status: 'blocked' }
          continue
        }
        yield {
          partition: r.partition,
          fields: r.fields,
          status: 'available',
          ...(r.estimatedRows !== undefined ? { estimatedRows: r.estimatedRows } : {}),
        }
      }
    },
    async begin(t, mode, from) {
      requireAccess()
      fieldsFor(i, t)
      known.clear()
      independent.clear()
      offset = 0
      verify = false
      total = undefined
      last = ''
      const upper = new Date(Math.floor(now() / 1000) * 1000).toISOString()
      return {
        upper,
        consistency: 'bounded',
        ...(mode === 'delta' && from
          ? { lower: new Date(instant(from.coveredThrough) - 120000).toISOString() }
          : {}),
      }
    },
    async scan(t, s) {
      requireAccess()
      const schema = fieldsFor(i, t)
      const plan =
        t.filterVersion === 'itsm-core'
          ? withIncludes(includes).find((p) => p.partition === t.partition)
          : undefined
      if (t.filterVersion === 'itsm-core') ensure(plan, 'scope_changed')
      const parts = [
        ...(plan ? [plan.query] : t.partition === 'sys_dictionary' ? ['elementISNOTEMPTY'] : []),
        ...(s.window.lower ? ['sys_updated_on>=' + timestamp(s.window.lower)] : []),
        'sys_updated_on<' + timestamp(s.window.upper),
        ...(verify ? [] : ['ORDERBYsys_updated_on']),
        'ORDERBYsys_id',
      ]
      const reply =
        grouped && plan && t.partition === 'sys_script_include'
          ? await grouped.get(
              path(t.partition, t.fields, parts.slice(1).join('^'), offset),
              t.signal,
              t.maxBytes,
            )
          : await get(path(t.partition, t.fields, parts.join('^'), offset), t.signal, t.maxBytes)
      const { result, count } = reply
      ensure(
        count !== undefined &&
          Number.isSafeInteger(count) &&
          count >= 0 &&
          result.length <= 100 &&
          offset + result.length <= count,
        'incomplete',
      )
      total ??= count
      ensure(total === count && count <= 50000, 'incomplete')
      const rows: Row[] = []
      for (const record of result) {
        if (plan) {
          ensure(plan.matches(record), 'scope_changed')
          for (const field of t.fields)
            if (codeField(field)) {
              try {
                ensure(Object.hasOwn(record, field))
                clean(String(record[field]))
              } catch {
                record[field] = null
              }
            }
        }
        const f = values(record, t.fields)
        const updated = f.sys_updated_on!,
          sys = f.sys_id!
        const order = (verify ? '' : updated) + sys
        ensure(
          order > last &&
            updated < timestamp(s.window.upper) &&
            (!s.window.lower || updated >= timestamp(s.window.lower)) &&
            (t.partition !== 'sys_dictionary' || f.element),
          'incomplete',
        )
        last = order
        const externalId = t.partition + '/' + sys
        const nativeVersion = updated + '-' + hash(f)
        const index = verify ? independent : known
        ensure(!index.has(externalId), 'incomplete')
        index.set(externalId, nativeVersion)
        if (!verify)
          rows.push({
            op: 'upsert',
            key: { kind: schema.kind, externalId },
            fields: f,
            proof: {
              observedAt: new Date(now()).toISOString(),
              nativeVersion,
              locator: externalId + '#' + schema.mandatory[2],
            },
            access: { policyRef: i.domain, version: proof, validUntil: i.validUntil },
          })
      }
      offset += 100
      if (offset < count)
        return {
          rows,
          scopeDigest: t.scopeDigest,
          state: 'more',
          nextPage: (verify ? 'check' : 'data') + offset,
        }
      ensure((verify ? independent : known).size === count, 'incomplete')
      if (!verify) {
        verify = true
        offset = 0
        last = ''
        return { rows, scopeDigest: t.scopeDigest, state: 'more', nextPage: 'check0' }
      }
      ensure(
        [...known].every(([k, v]) => independent.get(k) === v),
        'incomplete',
      )
      return {
        rows,
        scopeDigest: t.scopeDigest,
        state: 'complete',
        checkpoint: { cursor: hash([t.scopeDigest, s.window.upper]), coveredThrough: s.window.upper },
        completionProof: hash([...independent]),
      }
    },
    async authorize(_t, _a, keys) {
      return keys.map((key) => ({ key, decision: 'unknown' }))
    },
  }
  return { connector, independent }
}
