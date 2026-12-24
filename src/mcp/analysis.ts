import { countBodyTokens } from '../chunking/tokenizer.ts'
import { encoded } from '../graph/encoded.ts'
// @ts-expect-error Shared browser graph client.
import { fieldDependencies } from '../../apps/web/graph.js'

type Body = Record<string, unknown>
type Read = (route: string, args: Body) => Promise<Body>
type Rule = {
  id: string
  name: string
  category: string
  target: string
  active: boolean | null
  source_id: string
}
type Node = {
  id: string
  name: string
  source_id: string
  kind: string
  version: string
  locator?: string
  excerpt?: string
  evidence?: Node[]
}
type Edge = { from_id: string; to_id: string; relation: string; evidence: { locator: string }[] }
type Page = {
  nodes: Node[]
  edges: Edge[]
  items: Rule[]
  next_cursor?: string
  truncated?: boolean
  stop_reason?: string
  warnings?: unknown[]
}
type Dependencies = { tables: Node[]; parents: Node[]; target: Node; rows: Rule[]; reasons: string[] }

// Compact evidence by retaining a single locator prefix and per-field ranges.
// Never infer a missing operation or an empty script from absent excerpts.
function detail(n: Node) {
  const values: Record<string, string> = Object.create(null)
  const ranges: Record<string, string[]> = Object.create(null)
  const seen = new Set<string>()
  let base = ''
  for (const e of [n, ...(n.evidence ?? [])]) {
    if (!e.locator || !e.excerpt || seen.has(e.locator)) continue
    seen.add(e.locator)
    const hit = /^(.*)#(\w+)@(\d+-\d+)$/.exec(e.locator)
    if (!hit) continue
    const [, prefix, field, range] = hit
    if (
      !/^(sys_id|super_class|reference|internal_type|when|order|advanced|action_insert|action_update|action_query|action_delete|abort_action|filter_condition|condition|script|template)$/.test(
        field,
      )
    )
      continue
    if (base && prefix !== base) continue
    base = prefix
    values[field] = (values[field] ?? '') + e.excerpt
    ;(ranges[field] ??= []).push(range)
  }
  return { id: n.id, name: n.name, base, values, ranges }
}

export async function analyzeImpact(read: Read, source: string, args: Body, revision: unknown) {
  const started = performance.now()
  const table = String(args.table)
  const fields = args.fields as string[]
  const depth = Number(args.depth ?? 3)
  const issues = new Set<string>()
  const requests = new Map<string, Promise<Page>>()
  const post = (route: string, body: Body) => {
    const key = JSON.stringify([route, body])
    const hit = requests.get(key)
    if (hit) return hit
    if (requests.size >= 96) throw Error('QUOTA_EXCEEDED')
    const task = read(route, body).then((data) => {
      const page = data as Page
      if (page.warnings?.length) issues.add(route + ':snapshot_warning')
      return page
    })
    requests.set(key, task)
    return task
  }
  const results: Dependencies[] = await Promise.all(
    fields.map((field) => fieldDependencies(post, { table, field }, [source])),
  )
  if (results.some((r) => !r.tables.length)) throw Error('TABLE_UNRESOLVED')
  if (results.some((r) => !r.target)) throw Error('FIELD_UNRESOLVED')
  for (const r of results) for (const issue of r.reasons) issues.add(issue)
  const rules = (await post('graph/rules', { table })).items
  const applicable = new Map(
    rules
      .filter((r) => r.source_id === source && ['parent', 'direct'].includes(r.category))
      .map((r) => [r.id, r]),
  )
  const direct = new Set(results.flatMap((r) => r.rows.map((n) => n.id)))
  const selected = new Set([...direct].slice(0, 40))
  if (selected.size < direct.size) issues.add('direct:rule_limit')
  const names = new Map(results.map((r) => [r.target.id, r.target.name]))
  const evidence = new Map<string, Map<string, Set<string>>>()
  const inputs = new Set(results.map((r) => r.target.id))
  const changed = new Set<string>()
  async function expand(ids: string[], direction: 'in' | 'out') {
    const found = new Set<string>()
    for (let i = 0; i < ids.length; i += 20) {
      const group = ids.slice(i, i + 20)
      let cursor: string | undefined
      const cursors = new Set<string>()
      do {
        if (cursor && cursors.has(cursor)) {
          issues.add('dependencies:repeated_cursor')
          return found
        }
        if (cursor) cursors.add(cursor)
        if (requests.size >= 72) {
          issues.add('dependencies:request_limit')
          return found
        }
        const page = await post('graph/expand', {
          root_ids: group,
          direction,
          depth: 1,
          relations: direction === 'in' ? ['reads'] : ['reads', 'writes'],
          limit_edges: 100,
          cursor,
        })
        for (const n of page.nodes) if (n.kind === 'field' && n.source_id === source) names.set(n.id, n.name)
        for (const e of page.edges) {
          const { from_id: rule, to_id: field, relation } = e
          if (!applicable.has(rule) || !names.has(field)) continue
          if (direction === 'in') {
            if (group.includes(field) && relation === 'reads') found.add(rule)
            continue
          }
          if (!group.includes(rule)) continue
          if (depth === 1 && !inputs.has(field)) continue
          if (relation === 'writes' && !inputs.has(field)) changed.add(field)
          const refs = evidence.get(rule) ?? new Map<string, Set<string>>()
          const key = relation + ' ' + names.get(field)
          const locs = refs.get(key) ?? new Set<string>()
          for (const proof of e.evidence) locs.add(proof.locator.split('#').slice(1).join('#'))
          refs.set(key, locs)
          evidence.set(rule, refs)
        }
        cursor = page.next_cursor
        if (page.truncated && !cursor) issues.add('dependencies:' + page.stop_reason)
      } while (cursor)
    }
    return found
  }
  await expand([...selected], 'out')
  if (depth === 3 && changed.size) {
    const readers = await expand([...changed], 'in')
    const extra = [...readers].filter((id) => !direct.has(id))
    for (const id of extra) {
      if (selected.size >= 40) {
        issues.add('indirect:rule_limit')
        break
      }
      selected.add(id)
    }
    await expand(
      extra.filter((id) => selected.has(id)),
      'out',
    )
  }
  const lineage = [results[0].tables[0], ...results[0].parents]
  const info = new Map<string, ReturnType<typeof detail>>()
  async function inspect(ids: string[]): Promise<void> {
    if (!ids.length) return
    const page = await post('inspect', { resource_ids: ids })
    if (page.stop_reason === 'token_limit' && ids.length > 1 && requests.size < 82) {
      const mid = Math.ceil(ids.length / 2)
      await inspect(ids.slice(0, mid))
      await inspect(ids.slice(mid))
      return
    }
    if (page.truncated || page.nodes.length !== ids.length)
      issues.add('inspect:' + (page.stop_reason ?? 'missing'))
    for (const n of page.nodes) if (n.source_id === source) info.set(n.id, detail(n))
  }
  const ids = [...new Set([...lineage.map((n) => n.id), ...inputs, ...selected])]
  for (let i = 0; i < ids.length; i += 8) await inspect(ids.slice(i, i + 8))
  const operation = String(args.operation ?? 'update')
  const rows = [...selected].map((id) => {
    const rule = applicable.get(id)!
    const node = info.get(id)
    const v = node?.values
    const flag = v?.['action_' + operation]
    const edges = Object.fromEntries([...(evidence.get(id) ?? [])].map(([k, l]) => [k, [...l]]))
    if (!Object.keys(edges).length) issues.add('dependencies:missing_edge_evidence')
    const matched = results.filter((r) => r.rows.some((n) => n.id === id)).map((r) => r.target.name)
    for (const field of matched) {
      if (!Object.hasOwn(edges, 'reads ' + field) && !Object.hasOwn(edges, 'writes ' + field))
        issues.add('dependencies:unconfirmed_match')
    }
    const configured =
      rule.active === false || flag === 'false'
        ? false
        : rule.active === true && flag === 'true'
          ? true
          : null
    return {
      id,
      name: rule.name,
      table: rule.target,
      category: rule.category,
      active: rule.active,
      matched,
      operation_enabled: configured,
      edges,
      base: node?.base,
      values: v,
      ranges: node?.ranges,
    }
  })
  const conflicts: { left: string; right: string; reason: string; fields: string[] }[] = []
  for (const [i, a] of rows.entries())
    for (const b of rows.slice(i + 1)) {
      if (!a.operation_enabled || !b.operation_enabled) continue
      const overlap = Object.keys(a.edges).filter((k) => k.startsWith('writes ') && Object.hasOwn(b.edges, k))
      const tied =
        a.values?.when &&
        a.values.when === b.values?.when &&
        a.values.order &&
        a.values.order === b.values?.order
      if (!tied && !overlap.length) continue
      const filters = [a, b].map((r) => {
        const f = encoded(r.values?.filter_condition ?? '')
        if (f.incomplete || f.clauses.some((c) => c.join === 'NQ')) return []
        return f.clauses.filter((c, i) => c.join === 'AND' && f.clauses[i + 1]?.join !== 'OR')
      })
      const opposite = filters[0].some((c) =>
        filters[1].some(
          (d) =>
            c.field === d.field &&
            ['ISEMPTY', 'ISNOTEMPTY'].includes(c.operator) &&
            c.operator !== d.operator &&
            ['ISEMPTY', 'ISNOTEMPTY'].includes(d.operator),
        ),
      )
      if (conflicts.length >= 20) {
        issues.add('pairs:limit')
        break
      }
      conflicts.push({
        left: a.id,
        right: b.id,
        reason: opposite
          ? 'opposite_empty_checks_same_state'
          : overlap.length
            ? 'possible_shared_write'
            : 'same_phase_order',
        fields: overlap,
      })
    }
  const result = {
    source_id: source,
    revision,
    table,
    operation,
    depth,
    scope:
      'Visible static Business Rules. Matched fields are not triggers. Follow writes to readers, not reader to reader. No execution or tie order implied. Missing excerpts are unknown.',
    locator_format: 'base#field@range',
    lineage: lineage.map((n) => info.get(n.id) ?? n.name),
    fields: results.map((r) => info.get(r.target.id) ?? r.target.name),
    counts: {
      applicable: applicable.size,
      matched: direct.size,
      on_table: [...direct].filter((id) => applicable.get(id)?.category === 'direct').length,
      inherited: [...direct].filter((id) => applicable.get(id)?.category === 'parent').length,
      active: [...direct].filter((id) => applicable.get(id)?.active === true).length,
      inactive: [...direct].filter((id) => applicable.get(id)?.active === false).length,
      indirect: rows.filter((r) => !r.matched.length).length,
    },
    rules: rows,
    pairs: conflicts,
    partial: !!issues.size,
    reasons: [...issues],
  }
  const size = () => countBodyTokens(JSON.stringify(result))
  if (size() > 7600) {
    result.partial = true
    result.reasons.push('budget:inspect_scripts_by_id')
    const bySize = rows
      .filter((r) => r.values?.script)
      .sort((a, b) => b.values!.script.length - a.values!.script.length)
    for (const row of bySize) {
      delete row.values!.script
      delete row.ranges?.script
      if (size() <= 7600) break
    }
    if (size() > 7600 && conflicts.length) {
      conflicts.length = 0
      result.reasons.push('budget:pairs_omitted')
    }
    while (rows.length && size() > 7600) rows.pop()
    if (rows.length < selected.size) result.reasons.push('budget:rules_omitted')
    if (size() > 7800) throw Error('QUOTA_EXCEEDED')
  }
  const payload = JSON.stringify(result)
  return {
    ...result,
    metrics: {
      api_calls: requests.size,
      elapsed_ms: Math.round(performance.now() - started),
      payload_bytes: Buffer.byteLength(payload),
      e5_tokens: countBodyTokens(payload),
    },
  }
}
