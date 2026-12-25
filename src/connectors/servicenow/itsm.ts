import { ensure, ConnectorError } from '../validation.ts'
import { clean } from '../../documents/parse.ts'
import { table, codeField } from './tables.ts'
import type { Wire } from './client.ts'
import type { Rule } from './adapter.ts'

export const core = [
  'task',
  'incident',
  'incident_task',
  'problem',
  'problem_task',
  'change_request',
  'change_task',
  'sc_request',
  'sc_req_item',
  'sc_task',
]
const list = core.join(',')
type Profile = {
  partition: string
  fields: string[]
  query: string
  matches: (row: Record<string, unknown>) => boolean
}
function plan(
  partition: string,
  field: string,
  extra: string,
  query = field + 'IN' + list,
  matches: Profile['matches'] = (r) => core.includes(String(r[field])),
): Profile {
  const fields = ['sys_id', 'sys_updated_on', ...extra.split(' ')].sort()
  table(partition, fields, true, true)
  return { partition, fields, query, matches }
}
const acl = 'type=record^nameIN' + list + '^OR' + core.map((t) => 'nameSTARTSWITH' + t + '.').join('^OR')
const literals = core.flatMap((t) => ["'" + t + "'", '"' + t + '"'])
const usesTable = literals.map((t) => 'scriptLIKE' + t).join('^OR')
const containsTable = (r: Record<string, unknown>) =>
  literals.some((t) => String(r.script).toLowerCase().includes(t))
export const profiles = [
  plan('sys_db_object', 'name', 'name label super_class'),
  plan(
    'sys_dictionary',
    'name',
    'name element column_label internal_type reference mandatory read_only active',
    'nameIN' + list + '^elementISNOTEMPTY',
  ),
  plan(
    'sys_dictionary_override',
    'name',
    'name element base_table mandatory_override read_only_override calculation_override calculation reference_qual_override reference_qual',
  ),
  plan(
    'sys_script',
    'collection',
    'name collection active when order action_insert action_update action_delete action_query filter_condition condition script advanced template abort_action',
  ),
  plan('sys_choice', 'name', 'name element value label language sequence inactive dependent_value'),
  plan('sys_script_client', 'table', 'name table type field active applies_extended order condition script'),
  plan(
    'sys_ui_action',
    'table',
    'name table action_name client active order condition script client_script_v2',
  ),
  plan(
    'sys_ui_policy',
    'table',
    'short_description table order on_load reverse_if_false inherit active conditions script_true script_false',
  ),
  plan('sys_ui_policy_action', 'table', 'table field ui_policy mandatory visible cleared disabled'),
  plan(
    'sys_data_policy2',
    'model_table',
    'short_description model_table conditions active inherit reverse_if_false',
  ),
  plan('sys_data_policy_rule', 'table', 'table field sys_data_policy mandatory disabled'),
  plan('sysrule_assignment', 'table', 'table name active order condition script'),
  plan('sysrule_view', 'table', 'table name active order condition script'),
  plan(
    'sysrule_escalate',
    'table',
    'table name order condition assignment_script advanced_condition reset_condition pause_condition',
  ),
  plan(
    'sys_security_acl',
    'name',
    'name type operation active admin_overrides condition script',
    acl,
    (r) => r.type === 'record' && core.includes(String(r.name).split('.')[0]),
  ),
  plan('sysevent_email_action', 'collection', 'name collection active condition advanced_condition'),
  plan(
    'sys_script_include',
    'script',
    'name api_name active client_callable script',
    usesTable,
    containsTable,
  ),
  plan('sysauto_script', 'script', 'name run_type active condition script', usesTable, containsTable),
]
export function withIncludes(names: string[]) {
  ensure(
    names.length <= 200 &&
      names.join(',').length <= 3500 &&
      names.every((n) => /^[a-zA-Z_]\w*(?:\.\w+)?$/.test(n)),
    'scope_changed',
  )
  const filters = ['name', 'api_name']
    .map((key, i) => {
      const set = names.filter((n) => n.includes('.') === Boolean(i))
      return set.length ? '^OR' + key + 'IN' + set.join(',') : ''
    })
    .join('')
  const folded = new Set(names.map((n) => n.toLowerCase()))
  return profiles.map((p) =>
    p.partition !== 'sys_script_include'
      ? p
      : {
          ...p,
          query: p.query + filters,
          matches: (r: Record<string, unknown>) =>
            p.matches(r) || ['name', 'api_name'].some((k) => folded.has(String(r[k]).toLowerCase())),
        },
  )
}
export function devTransport(send: Wire, user: string, password: string, includes: string[] = [], scriptFields?: string[]) {
  ensure(user && password && !user.includes(':'), 'auth')
  const Authorization = 'Basic ' + Buffer.from(user + ':' + password).toString('base64')
  const transport = scopedTransport(send, includes, { Authorization })
  // Existing DEV snapshots predate these three optional Business Rule fields.
  // Keep the approved projection on the wire and retain the full rule hash check.
  if (scriptFields) {
    const index = transport.plans.findIndex((p) => p.partition === 'sys_script')
    const plan = transport.plans[index]
    const legacy = plan.fields.filter((f) => !['advanced', 'template', 'abort_action'].includes(f))
    const matches = (fields: string[]) => JSON.stringify(fields) === JSON.stringify(scriptFields)
    ensure(matches(plan.fields) || matches(legacy), 'scope_changed')
    if (matches(legacy)) transport.plans[index] = { ...plan, fields: legacy }
  }
  return transport
}
export function scopedTransport(send: Wire, includes: string[], headers: Record<string, string> = {}) {
  const plans = withIncludes(includes)
  const cache = new Map<string, { result: Record<string, unknown>[]; count: number }>()
  const includePlan = plans.find((p) => p.partition === 'sys_script_include')!
  const filters = [usesTable]
  for (let i = 0; i < includes.length; i += 20) {
    const filter = withIncludes(includes.slice(i, i + 20))
      .find((p) => p.partition === 'sys_script_include')!
      .query.slice(usesTable.length + 3)
    ensure(filter.length < 1350, 'scope_changed')
    filters.push(filter)
  }
  let page: { query: string; rows: Record<string, unknown>[] } | undefined
  const excluded = new Set<string>()
  const stats = {
    requests: 0,
    bytes: 0,
    get withheldCodeFields() {
      return excluded.size
    },
  }
  async function get(path: string, signal: AbortSignal, cap: number, wire = send) {
    const url = new URL(path, 'https://localhost')
    const p = plans.find((p) => url.pathname === '/api/now/table/' + p.partition)
    const params = url.searchParams
    ensure(
      p && url.origin === 'https://localhost' && params.get('sysparm_fields') === p.fields.join(','),
      'scope_changed',
    )
    const query = params.get('sysparm_query') ?? ''
    const canary = /^sys_id=([a-f0-9]{32})$/.exec(query)
    if (canary) {
      const hit = cache.get(p.partition)
      if (hit?.result[0]?.sys_id === canary[1]) return hit
    }
    ensure(
      /^(?:ORDERBYsys_id|sys_id=[a-f0-9]{32}|(?:elementISNOTEMPTY\^)?(?:sys_updated_on>=[0-9 :\-]+\^)?sys_updated_on<[0-9 :\-]+\^(?:ORDERBYsys_updated_on\^)?ORDERBYsys_id)$/.test(
        query,
      ),
      'scope_changed',
    )
    async function fetchPage(profile: Profile, filter: string) {
      params.set('sysparm_query', filter + '^' + query)
      params.set('sysparm_display_value', 'false')
      params.set('sysparm_exclude_reference_link', 'true')
      stats.requests++
      const res = await wire(url.pathname + '?' + params, headers, undefined, signal, cap)
      stats.bytes += res.bytes ?? 0
      if (res.status === 429) throw new ConnectorError('throttled', res.retryAfterMs)
      if (res.status >= 500) throw new ConnectorError('transient')
      ensure(res.status === 200, res.status === 401 ? 'auth' : 'forbidden')
      const rows = (res.data as { result: Record<string, unknown>[] })?.result
      ensure(Array.isArray(rows) && res.count !== undefined && rows.length <= 100, 'incomplete')
      for (const r of rows) {
        ensure(profile.matches(r), 'scope_changed')
        for (const f of profile.fields) {
          if (!codeField(f)) {
            ensure(Object.hasOwn(r, f), 'scope_changed')
            continue
          }
          // Missing or sensitive code is never stored, indexed, or granted.
          try {
            ensure(Object.hasOwn(r, f))
            clean(String(r[f]))
          } catch {
            excluded.add(profile.partition + '/' + r.sys_id + '/' + f)
            r[f] = null
          }
        }
      }
      return { result: rows, count: res.count }
    }
    if (p !== includePlan || filters.length === 1) return fetchPage(p, p.query)
    // Merge overlapping scopes once per pass. The independent verification uses its own GETs.
    const start = Number(params.get('sysparm_offset') ?? 0)
    const limit = Number(params.get('sysparm_limit'))
    ensure(Number.isSafeInteger(start) && start >= 0 && (limit === 100 || limit === 1), 'scope_changed')
    // Discovery needs one readable canary, not the complete union of scripts.
    // Keep the same canary when adding dependency filters to a populated core.
    if (limit === 1) {
      ensure(start === 0, 'scope_changed')
      for (const filter of filters) {
        const batch = await fetchPage(p, filter)
        ensure(batch.result.length === Math.min(1, batch.count), 'incomplete')
        if (batch.count) return { result: batch.result, count: 1 }
      }
      return { result: [], count: 0 }
    }
    if (!start) {
      page = undefined
      const merged = new Map<string, Record<string, unknown>>()
      params.set('sysparm_limit', '100')
      for (const filter of filters) {
        let total: number | undefined
        const seen = new Set<string>()
        do {
          params.set('sysparm_offset', String(seen.size))
          const batch = await fetchPage(p, filter)
          total ??= batch.count
          ensure(
            total === batch.count &&
              total <= 5000 &&
              batch.result.length === Math.min(100, total - seen.size),
            'incomplete',
          )
          for (const row of batch.result) {
            const id = row.sys_id
            ensure(typeof id === 'string' && !seen.has(id), 'incomplete')
            seen.add(id)
            const prev = merged.get(id)
            ensure(!prev || p.fields.every((k) => prev[k] === row[k]), 'incomplete')
            merged.set(id, row)
            ensure(merged.size <= 5000, 'incomplete')
          }
        } while (seen.size < total)
      }
      const key = (r: Record<string, unknown>) =>
        (query.includes('ORDERBYsys_updated_on') ? String(r.sys_updated_on) : '') + r.sys_id
      page = { query, rows: [...merged.values()].sort((a, b) => (key(a) < key(b) ? -1 : 1)) }
    }
    ensure(page?.query === query, 'incomplete')
    const rows = page.rows
    if (start + limit >= rows.length) page = undefined
    return { result: rows.slice(start, start + limit), count: rows.length }
  }
  async function inspect(p: Profile) {
    const params = new URLSearchParams({
      sysparm_fields: p.fields.join(','),
      sysparm_limit: '1',
      sysparm_query: 'ORDERBYsys_id',
    })
    const first = await get(
      '/api/now/table/' + p.partition + '?' + params,
      AbortSignal.timeout(20000),
      16 * 1024 * 1024,
    )
    if (!first.count) {
      ensure(!first.result.length)
      return { count: 0 }
    }
    const canary = first.result[0]?.sys_id
    ensure(typeof canary === 'string' && /^[a-f0-9]{32}$/.test(canary), 'incomplete')
    cache.set(p.partition, { result: first.result, count: 1 })
    const rule: Rule = {
      partition: p.partition,
      fields: p.fields,
      canary,
      extended: true,
      allowCode: p.fields.some(codeField),
    }
    return {
      count: p.partition === includePlan.partition && filters.length > 1 ? undefined : first.count,
      rule,
    }
  }
  return { get, inspect, stats, plans }
}
