import type { Sql } from '../db/transaction.ts'
import type { Snapshot } from '../context/resolve.ts'
import { parseGraph, type GraphRow, type Edge, type Node } from '../graph/visibility.ts'
import { evaluate, overlap, components, type Values } from '../graph/reasoning.ts'
import { countBodyTokens } from '../chunking/tokenizer.ts'
import { excerpts } from './pinned.ts'
import type { Row } from './citations.ts'

type Args = Record<string, unknown>
type Scenario = { operation?: string; previous?: Values; current: Values }
type Extra = { resolved: string; name: string } | { effect: string; owner: string }
type Part = { item: GraphRow['item'] | Extra }
const readKinds = ['reads', 'writes', 'controls', 'governs', 'targets', 'overrides', 'has_choice']
const meta =
  /^(sys_id|internal_type|reference|mandatory|read_only|default_value|active|inherit|applies_extended|order|when|action_insert|action_update|action_query|action_delete|advanced|abort_action|disabled|cleared|visible|on_load|reverse_if_false|mandatory_override|read_only_override|calculation_override|reference_qual_override|value|label|type|operation|super_class)$/
const code =
  /^(script|script_true|script_false|client_script_v2|assignment_script|calculation|advanced_condition|condition|filter_condition|conditions|template|reset_condition|pause_condition|reference_qual|condition_script)$/

async function projection(db: Sql, pin: Snapshot, source: string, table: string, descendants: boolean) {
  const selected = pin.sources.find((s) => s.source_id === source)
  if (!selected) throw Error('INVALID_REQUEST')
  const { rows } = await db.query<Part>('select item from lake.focused_analysis($1,$2,$3,$4) limit 20001', [
    pin.workspace_id,
    JSON.stringify([selected]),
    table,
    descendants,
  ])
  if (rows.length > 20000) throw Error('QUOTA_EXCEEDED')
  const definitions = new Map<string, string>(),
    effects = new Map<string, string[]>(),
    raw: GraphRow[] = []
  for (const { item } of rows) {
    if ('resolved' in item) definitions.set(item.name.split('.')[1], item.resolved)
    else if ('effect' in item) effects.set(item.owner, [...(effects.get(item.owner) ?? []), item.effect])
    else raw.push({ item })
  }
  const graph = parseGraph(raw)
  const nodes = new Map(graph.nodes.filter((n) => n.source === source && !n.private).map((n) => [n.id, n]))
  const roots = [...nodes.values()].filter((n) => n.kind === 'table' && n.label === table)
  if (roots.length !== 1) throw Error('NOT_FOUND')
  const edges = graph.edges.filter((e) => nodes.has(e.from) && nodes.has(e.to) && !e.private)
  const outgoing = new Map<string, Edge[]>(),
    incoming = new Map<string, Edge[]>()
  for (const e of edges) {
    if (!outgoing.has(e.from)) outgoing.set(e.from, [])
    if (!incoming.has(e.to)) incoming.set(e.to, [])
    outgoing.get(e.from)!.push(e)
    incoming.get(e.to)!.push(e)
  }
  const out = (id: string) => outgoing.get(id) ?? []
  const reasons = new Set<string>()
  if (selected.coverage !== 'complete') reasons.add('source:' + selected.coverage)
  for (const w of pin.warnings) if (!w.source_id || w.source_id === source) reasons.add('snapshot:' + w.code)
  const lineage = [roots[0]]
  while (true) {
    const parents = out(lineage.at(-1)!.id).filter((e) => e.relation === 'extends')
    if (!parents.length) break
    const n = nodes.get(parents[0].to)!
    if (parents.length !== 1 || n.kind !== 'table' || lineage.includes(n) || lineage.length > 16) {
      reasons.add('inheritance:ambiguous_or_cycle')
      break
    }
    lineage.push(n)
  }
  const family = new Set(lineage.map((n) => n.id))
  const children = new Set<string>()
  if (descendants) {
    const queue = [roots[0].id]
    for (const id of queue) {
      for (const e of incoming.get(id) ?? []) {
        if (e.relation !== 'extends' || family.has(e.from) || nodes.get(e.from)?.kind !== 'table') continue
        if (out(e.from).filter((x) => x.relation === 'extends').length !== 1) {
          reasons.add('inheritance:ambiguous_or_cycle')
          continue
        }
        family.add(e.from)
        children.add(e.from)
        queue.push(e.from)
      }
    }
  }
  const binding = new Map<string, string>()
  const owners = new Set<string>()
  for (const e of edges) {
    if (family.has(e.to) && ['applies_to', 'targets', 'governs', 'governs_fields'].includes(e.relation)) {
      binding.set(e.from, e.to)
      owners.add(e.from)
    }
  }
  const cross = new Set<string>()
  for (const e of edges) {
    if (e.relation !== 'uses_table' || !family.has(e.to) || binding.has(e.from)) continue
    cross.add(e.from)
    owners.add(e.from)
  }
  const fields = new Set([...definitions.values()].filter((id) => nodes.has(id)))
  // ACLs, choices and inherited definitions also have field-level targets.
  for (const e of edges) {
    if (fields.has(e.to) && e.relation === 'governs') owners.add(e.from)
    if (fields.has(e.from) && e.relation === 'has_choice') owners.add(e.to)
  }
  const policy = new Map<string, string>()
  for (const e of edges)
    if (e.relation === 'policy' && owners.has(e.to)) {
      owners.add(e.from)
      policy.set(e.from, e.to)
    }
  const links = edges.filter(
    (e) => owners.has(e.from) || owners.has(e.to) || family.has(e.from) || fields.has(e.from),
  )
  return {
    selected,
    descendants,
    children,
    cross,
    nodes,
    edges,
    definitions,
    fields,
    effects,
    reasons,
    lineage,
    owners,
    policy,
    binding,
    links,
    gaps: graph.gaps,
    out,
  }
}

function facts(n: Node, rows: Row[], detail: string) {
  const values: Record<string, string> = Object.create(null)
  const evidence: { locator: string; text?: string }[] = []
  const seen = new Set<string>()
  for (const { citation: c, body } of rows) {
    if (c.resource !== n.id || c.source !== n.source || c.version !== n.version || seen.has(c.locator))
      continue
    seen.add(c.locator)
    if (meta.test(c.field) || ['conditions', 'filter_condition', 'condition', 'template'].includes(c.field)) {
      if (!Object.hasOwn(values, c.field)) values[c.field] = body
      else values[c.field] += body
      if (detail !== 'summary') evidence.push({ locator: c.locator })
    } else if (code.test(c.field) && detail === 'evidence') evidence.push({ locator: c.locator, text: body })
  }
  Object.assign(values, (n as Node & { analysis?: Record<string, string> }).analysis)
  return {
    id: n.id,
    name: n.label ?? n.kind,
    kind: n.kind,
    version: n.version,
    active: n.active ?? null,
    values,
    evidence,
  }
}

export async function analyzeTable(db: Sql, pin: Snapshot, args: Args, prior?: Snapshot) {
  const started = performance.now()
  const source = String(args.source_id ?? (pin.sources.length === 1 ? pin.sources[0].source_id : ''))
  const table = String(args.table)
  const names = (args.fields ?? []) as string[]
  const detail = String(args.detail ?? 'evidence')
  const budget = Number(args.max_tokens ?? 7600),
    depth = Number(args.depth ?? 3),
    offset = Number(args.offset ?? 0)
  const op = String(args.operation ?? 'update'),
    dir = String(args.direction ?? 'both')
  const scenarios = (args.scenarios ?? []) as Scenario[]
  if (
    !source ||
    (prior &&
      (prior.workspace_id !== pin.workspace_id ||
        prior.sources.find((s) => s.source_id === source)?.epoch !==
          pin.sources.find((s) => s.source_id === source)?.epoch))
  )
    throw Error('INVALID_REQUEST')
  const p = await projection(db, pin, source, table, Boolean(args.include_descendants ?? names.length))
  const { nodes, definitions, owners, reasons } = p
  const target = new Set<string>()
  for (const name of names) {
    const id = definitions.get(name)
    if (id && p.fields.has(id)) target.add(id)
    else reasons.add('field:unresolved:' + name)
  }
  const applicable = [...owners].filter(
    (id) =>
      nodes.get(id)?.kind === 'business_rule' && !p.cross.has(id) && !p.children.has(p.binding.get(id) ?? ''),
  )
  const base = new Set(p.lineage.map((n) => n.id))
  const localFields = new Set([...p.fields])
  const byField = new Map<string, Array<{ id: string; edge: Edge }>>()
  const byOwner = new Map<string, Edge[]>()
  const calls = new Map<string, Set<string>>()
  const addCall = (a: string, b: string) => {
    if (!calls.has(a)) calls.set(a, new Set())
    calls.get(a)!.add(b)
  }
  for (const e of p.edges) {
    if (e.relation === 'calls' && nodes.get(e.to)?.kind === 'script_include') {
      addCall(e.from, e.to)
      if (names.length && dir !== 'out') addCall(e.to, e.from)
    }
    if (['emits', 'configured_handler'].includes(e.relation)) addCall(e.from, e.to)
    if (e.relation === 'policy') {
      addCall(e.from, e.to)
      addCall(e.to, e.from)
    }
    if (!readKinds.includes(e.relation)) continue
    const reversed = e.relation === 'has_choice'
    const key = reversed ? e.from : e.to,
      id = reversed ? e.to : e.from
    if (nodes.get(key)?.kind !== 'field') continue
    if (!owners.has(id) && nodes.get(id)?.kind !== 'script_include') continue
    if (!byField.has(key)) byField.set(key, [])
    byField.get(key)!.push({ id, edge: e })
    if (!byOwner.has(id)) byOwner.set(id, [])
    byOwner.get(id)!.push(e)
  }
  const visits = new Map<string, number>()
  // Positive integer costs, bounded by the request schema. Process shortest distances first.
  const buckets = Array.from({ length: depth + 1 }, () => [] as string[])
  const enqueue = (id: string, d: number) => {
    if ((visits.get(id) ?? Infinity) <= d || d > depth) return
    visits.set(id, d)
    buckets[d].push(id)
  }
  if (!names.length) for (const id of owners) enqueue(id, 1)
  else
    for (const field of target)
      for (const { id, edge } of byField.get(field) ?? []) {
        if ((dir === 'in' && edge.relation === 'reads') || (dir === 'out' && edge.relation === 'writes'))
          continue
        enqueue(id, 1)
      }
  for (let d = 1; d < depth; d++)
    for (const id of buckets[d]) {
      if (visits.get(id) !== d) continue
      for (const next of calls.get(id) ?? []) enqueue(next, d + 1)
      for (const e of byOwner.get(id) ?? []) {
        if (e.relation !== 'writes' && e.relation !== 'reads') continue
        if ((e.relation === 'reads' && dir === 'out') || (e.relation === 'writes' && dir === 'in')) continue
        if (!localFields.has(e.to)) continue
        for (const other of byField.get(e.to) ?? []) {
          if (other.edge.relation === (e.relation === 'writes' ? 'reads' : 'writes')) enqueue(other.id, d + 2)
        }
      }
    }
  const relevant = new Set([...base, ...target, ...visits.keys()])
  const gaps = p.gaps.filter(
    (g) => relevant.has(g.owner) && (!base.has(g.owner) || g.locator.includes('#super_class')),
  )
  if (gaps.length) reasons.add('graph:unresolved_in_scope')
  const linked = new Set(
    p.edges
      .filter(
        (e) =>
          ['calls', 'emits', 'configured_handler'].includes(e.relation) &&
          visits.has(e.from) &&
          visits.has(e.to),
      )
      .flatMap((e) => [e.from, e.to]),
  )
  const phase = ['before_display', 'before', 'after', 'async']
  const rank = (id: string) => {
    const v = (nodes.get(id) as Node & { analysis?: Record<string, string> }).analysis
    const index = phase.indexOf(v?.when ?? '')
    return [index < 0 ? phase.length : index, Number(v?.order ?? Infinity)]
  }
  const ordered = [...visits.keys()]
    .filter((id) =>
      args.view === 'order'
        ? nodes.get(id)?.kind === 'business_rule' &&
          !p.cross.has(id) &&
          !p.children.has(p.binding.get(id) ?? '')
        : args.view === 'conflicts'
          ? [
              'business_rule',
              'ui_policy',
              'ui_policy_action',
              'data_policy',
              'data_policy_action',
              'client_script',
            ].includes(nodes.get(id)!.kind)
          : args.view !== 'calls' || linked.has(id) || p.effects.has(id),
    )
    .sort(
      (a, b) =>
        visits.get(a)! - visits.get(b)! ||
        Number(nodes.get(b)?.kind === 'business_rule') - Number(nodes.get(a)?.kind === 'business_rule') ||
        (nodes.get(a)?.label ?? '').localeCompare(nodes.get(b)?.label ?? '') ||
        a.localeCompare(b),
    )
  if (args.view === 'order')
    ordered.sort((a, b) => {
      const x = rank(a),
        y = rank(b)
      return x[0] - y[0] || x[1] - y[1]
    })
  const batch = ordered.slice(offset, offset + 40)
  const ids = [...new Set([...base, ...target, ...batch])]
  const chunks = await excerpts(db, pin, ids, 33)
  const get = (id: string) => {
    const rows = chunks.get(id) ?? []
    if (rows.length > 32) reasons.add('evidence:chunk_limit')
    const result = facts(nodes.get(id)!, rows.slice(0, 32), detail)
    if (rows.length > 32) {
      // A partial predicate cannot establish either a match or a contradiction.
      if (result.values.filter_condition) delete result.values.filter_condition
      if (result.values.conditions) delete result.values.conditions
    }
    return result
  }
  const describeObject = (id: string) => {
    const node = get(id),
      v = node.values
    const relation = p.binding.get(id) ?? p.binding.get(p.policy.get(id) ?? '')
    const descendant = !!relation && p.children.has(relation)
    const inherited = !!relation && !descendant && relation !== p.lineage[0].id
    const eligible = (operation: string) => {
      if (node.active === false || (inherited && (v.inherit === 'false' || v.applies_extended === 'false')))
        return false
      if (node.kind !== 'business_rule' || p.cross.has(id) || descendant || !relation) return null
      const flag = v['action_' + operation]
      return flag === 'false' ? false : flag === 'true' && node.active === true ? true : null
    }
    const evaluations = scenarios.map((s) => {
      const enabled = eligible(s.operation ?? op)
      const filter = v.filter_condition ?? v.conditions
      const match = filter !== undefined ? evaluate(filter, s.current, s.previous) : null
      return { operation_enabled: enabled, filter: match, excluded: enabled === false || match === false }
    })
    const links = (byOwner.get(id) ?? []).map((e) => ({
      field: nodes.get(e.relation === 'has_choice' ? e.from : e.to)?.label,
      relation: e.relation,
      ...(detail !== 'summary' ? { locators: e.evidence.slice(0, 4).map((x) => x.locator) } : {}),
    }))
    return {
      ...node,
      table: relation ? nodes.get(relation)?.label : undefined,
      inherited,
      ...(descendant ? { descendant: true } : {}),
      ...(p.cross.has(id) ? { cross_table: true } : {}),
      distance: visits.get(id),
      operation_enabled: eligible(op),
      evaluations,
      links,
      effects: p.effects.get(id) ?? [],
    }
  }
  const objects = batch.map(describeObject)
  const pairs: Array<{ a: string; b: string; reason: string; conditions: string }> = []
  // Group by field ID or phase/order before pairing to avoid an all-pairs scan.
  const groups = new Map<string, string[]>()
  const group = (key: string, id: string) => {
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(id)
  }
  const eligible = new Map<string, ReturnType<typeof describeObject>>()
  for (const id of [...visits.keys()].sort()) {
    const o = describeObject(id)
    if (o.active === false || o.operation_enabled === false || p.cross.has(id) || o.descendant) continue
    if (
      !o.operation_enabled &&
      !['client_script', 'ui_policy', 'data_policy', 'ui_policy_action', 'data_policy_action'].includes(
        o.kind,
      )
    )
      continue
    if (nodes.get(p.policy.get(id) ?? '')?.active === false) continue
    eligible.set(id, o)
    for (const field of new Set(
      (byOwner.get(id) ?? []).filter((e) => e.relation === 'writes').map((e) => e.to),
    ))
      group('write/' + field, id)
    if (o.operation_enabled && o.values.when && o.values.order)
      group('order/' + JSON.stringify([o.values.when, o.values.order]), id)
  }
  const seenPairs = new Set<string>()
  outer: for (const [key, ids] of [...groups].sort(([a], [b]) => b.localeCompare(a))) {
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const a = eligible.get(ids[i])!,
          b = eligible.get(ids[j])!
        const pair = a.id + '/' + b.id
        if (seenPairs.has(pair)) continue
        if (pairs.length >= 20) {
          reasons.add('pairs:limit')
          break outer
        }
        seenPairs.add(pair)
        pairs.push({
          a: a.id,
          b: b.id,
          reason: key.startsWith('write/') ? 'shared_write' : 'same_phase_order',
          conditions: overlap(
            a.values.filter_condition ?? a.values.conditions,
            b.values.filter_condition ?? b.values.conditions,
          ),
        })
      }
  }
  const missing = [...new Set(pairs.flatMap((pair) => [pair.a, pair.b]))].filter((id) => !chunks.has(id))
  if (missing.length) {
    for (const [id, rows] of await excerpts(db, pin, missing, 33)) chunks.set(id, rows)
    const condition = (id: string) => {
      const v = get(id).values
      return v.filter_condition ?? v.conditions
    }
    for (const pair of pairs) pair.conditions = overlap(condition(pair.a), condition(pair.b))
  }
  const activeEdges = p.edges.filter(
    (e) =>
      visits.has(e.from) &&
      nodes.get(e.from)?.active !== false &&
      nodes.get(e.to)?.active !== false &&
      ['reads', 'writes', 'calls'].includes(e.relation),
  )
  const arcs = activeEdges.map((e) => (e.relation === 'reads' ? [e.to, e.from] : [e.from, e.to]))
  const cycles = components(arcs)
    .filter((ids) => ids.filter((id) => nodes.get(id)?.kind !== 'field').length >= 2)
    .map((ids) => {
      const members = new Set(ids)
      return {
        ids,
        members: ids.map((id) => nodes.get(id)?.label ?? id),
        edges: ids.flatMap((id) =>
          p
            .out(id)
            .filter((e) => members.has(e.to) && ['reads', 'writes', 'calls'].includes(e.relation))
            .map((e) => ({ id: e.id, from: e.from, to: e.to, relation: e.relation })),
        ),
      }
    })
  const audit = gaps.slice(0, 40).map((g) => ({ id: g.owner, reason: g.reason, locator: g.locator }))
  for (const id of visits.keys()) {
    if (audit.length >= 60) break
    if (nodes.get(id)?.active === false || nodes.get(id)?.kind !== 'business_rule') continue
    for (const effect of p.effects.get(id) ?? []) {
      const prefix = 'effect/update/current/'
      if (effect.startsWith(prefix)) {
        audit.push({ id, reason: 'possible_self_update', locator: effect.slice(prefix.length) })
        break
      }
    }
  }
  if (detail === 'audit') {
    // Cross-check lexical evidence independently. Candidates are never promoted to edges.
    for (const o of objects)
      for (const row of chunks.get(o.id) ?? []) {
        if (!code.test(row.citation.field)) continue
        const hits = row.body.matchAll(
          /\b(?:current|previous)\.([a-z_]\w*)|(?:^|\^)(?:OR|NQ)?([a-z_][a-z0-9_]*)(?==|!=|ISNOTEMPTY|ISEMPTY|VALCHANGES)/g,
        )
        for (const hit of hits) {
          const name = hit[1] ?? hit[2]
          if (!definitions.has(name) || o.links.some((l) => l.field?.endsWith('.' + name))) continue
          if (audit.length < 60)
            audit.push({ id: o.id, reason: 'check_dependency:' + name, locator: row.citation.locator })
        }
      }
  }
  const objectsByKind: Record<string, number> = Object.create(null)
  for (const id of visits.keys()) {
    const kind = nodes.get(id)!.kind
    objectsByKind[kind] = (objectsByKind[kind] ?? 0) + 1
  }
  const direct = applicable.filter((id) => visits.get(id) === 1)
  const rankedFields = [...p.fields].sort(
    (a, b) =>
      (byField.get(b)?.length ?? 0) - (byField.get(a)?.length ?? 0) ||
      String(nodes.get(a)?.label).localeCompare(String(nodes.get(b)?.label)),
  )
  const links = p.edges
    .filter(
      (e) =>
        visits.has(e.from) &&
        visits.has(e.to) &&
        ['policy', 'calls', 'emits', 'configured_handler'].includes(e.relation) &&
        (args.view !== 'calls' || (e.relation !== 'policy' && batch.includes(e.from))),
    )
    .map((e) => ({ from: e.from, to: e.to, relation: e.relation, locator: e.evidence[0].locator }))
  const changes = prior ? await compare(db, prior, source, table, p, pin) : undefined
  const fields = names.length
    ? [...target].map(get)
    : rankedFields
        .slice(0, 100)
        .map((id) => ({ id, name: nodes.get(id)?.label, relations: byField.get(id)?.length ?? 0 }))
  if (!names.length && rankedFields.length > 100) reasons.add('fields:top_100')
  const answer = {
    snapshot_id: pin.snapshot_id,
    source_id: source,
    revision: p.selected.published_revision,
    table,
    lineage: p.lineage.map((n) => get(n.id)),
    fields,
    objects,
    links,
    cycles,
    pairs,
    audit,
    changes,
    counts: {
      applicable: applicable.length,
      matched: direct.length,
      on_table: direct.filter((id) => p.binding.get(id) === p.lineage[0].id).length,
      table_rules: applicable.filter((id) => p.binding.get(id) === p.lineage[0].id).length,
      parent_rules: applicable.filter((id) => p.binding.get(id) !== p.lineage[0].id).length,
      active_rules: applicable.filter((id) => nodes.get(id)?.active === true).length,
      inherited: direct.filter((id) => p.binding.get(id) !== p.lineage[0].id).length,
      active: direct.filter((id) => nodes.get(id)?.active === true).length,
      inactive: direct.filter((id) => nodes.get(id)?.active === false).length,
      indirect: applicable.filter((id) => (visits.get(id) ?? 0) > 1).length,
      fields: p.fields.size,
      objects: ordered.length,
      by_kind: objectsByKind,
      unresolved: gaps.length,
      cycles: cycles.length,
    },
    coverage: {
      source: p.selected.coverage,
      fields: names.length === target.size ? 'resolved' : 'unresolved',
      traversal_depth: depth,
      operation: op,
      direction: dir,
      runtime: 'not_observed',
      pairs: 'all_visited_up_to_20',
      scope: 'visible_static_dependencies',
      scenarios: 'only operation flags and literal encoded filters; null means unknown; no script execution',
    },
    reasons: [...reasons],
    partial: !!reasons.size,
    next_offset: null as number | null,
    metrics: { elapsed_ms: 0, payload_bytes: 0, e5_tokens: 0 },
  }
  const size = () => countBodyTokens(JSON.stringify(answer))
  const flag = (reason: string) => {
    answer.partial = true
    if (!answer.reasons.includes(reason)) answer.reasons.push(reason)
  }
  // Preserve a complete, cited page whenever a single object fits.
  if (size() > budget - 64 && objects.length > 1) {
    const page = objects.slice()
    let lo = 1,
      hi = page.length - 1
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      objects.splice(0, objects.length, ...page.slice(0, mid))
      if (size() <= budget - 64) lo = mid
      else hi = mid - 1
    }
    objects.splice(0, objects.length, ...page.slice(0, lo))
  }
  if (size() > budget - 64) {
    flag('budget:compact_evidence')
    for (const o of objects) for (const evidence of o.evidence) delete evidence.text
  }
  if (size() > budget - 64) {
    flag('budget:compact_graph')
    pairs.length = 0
    cycles.length = 0
    links.length = 0
    audit.length = 0
    if (changes) {
      changes.details.length = 0
      changes.added.length = 0
      changes.removed.length = 0
    }
    if (!names.length) fields.length = Math.min(fields.length, 15)
  }
  if (size() > budget - 64) {
    flag('budget:locators')
    for (const o of objects) {
      o.evidence.length = 0
      for (const e of o.links) delete e.locators
    }
  }
  if (offset + objects.length < ordered.length) {
    if (!objects.length) throw Error('QUOTA_EXCEEDED')
    answer.next_offset = offset + objects.length
    flag('objects:next_page')
  }
  if (size() > budget - 16) throw Error('QUOTA_EXCEEDED')
  answer.metrics = {
    elapsed_ms: Math.round(performance.now() - started),
    payload_bytes: Buffer.byteLength(JSON.stringify(answer)),
    e5_tokens: size(),
  }
  return answer
}

async function compare(
  db: Sql,
  prior: Snapshot,
  source: string,
  table: string,
  p: Awaited<ReturnType<typeof projection>>,
  current: Snapshot,
) {
  const old = await projection(db, prior, source, table, p.descendants)
  const describe = (g: typeof p) => {
    const ids = new Set([...g.owners, ...g.fields, ...g.lineage.map((n) => n.id)])
    const versions = new Map([...ids].map((id) => [id, g.nodes.get(id)!.version]))
    const edges = new Set(
      g.links
        .filter((e) => ids.has(e.from) && ids.has(e.to))
        .map((e) => [e.from, e.relation, e.to].join('|')),
    )
    return { versions, edges }
  }
  const a = describe(old),
    b = describe(p)
  const delta = (left: Set<string>, right: Set<string>) => [...left].filter((k) => !right.has(k))
  const changed = [...b.versions.keys()].filter(
    (id) => a.versions.has(id) && a.versions.get(id) !== b.versions.get(id),
  )
  const added = delta(b.edges, a.edges),
    removed = delta(a.edges, b.edges)
  const sample = changed.slice(0, 12)
  const before = sample.length ? await excerpts(db, prior, sample, 32) : new Map<string, Row[]>()
  const after = sample.length ? await excerpts(db, current, sample, 32) : new Map<string, Row[]>()
  const details = sample.map((id) => {
    const values = (n: Node, rows: Row[]) => {
      const data = facts(n, rows, 'summary').values
      for (const { citation: c, body } of rows)
        if (
          code.test(c.field) &&
          !['conditions', 'filter_condition', 'condition', 'template'].includes(c.field)
        )
          data[c.field] = (data[c.field] ?? '') + body
      return data
    }
    const left = values(old.nodes.get(id)!, before.get(id) ?? [])
    const right = values(p.nodes.get(id)!, after.get(id) ?? [])
    return {
      id,
      name: p.nodes.get(id)?.label,
      fields: [...new Set([...Object.keys(left), ...Object.keys(right)])]
        .filter((k) => left[k] !== right[k])
        .sort((a, b) => Number(code.test(b)) - Number(code.test(a)))
        .slice(0, 6)
        .map((k) =>
          code.test(k)
            ? { key: k, changed: true }
            : { key: k, before: left[k]?.slice(0, 120) ?? null, after: right[k]?.slice(0, 120) ?? null },
        ),
    }
  })
  return {
    from: old.selected.published_revision,
    to: p.selected.published_revision,
    details,
    changed: changed.length,
    examples: changed.slice(0, 12).map((id) => p.nodes.get(id)?.label),
    became_visible: delta(new Set(b.versions.keys()), new Set(a.versions.keys())).length,
    no_longer_visible: delta(new Set(a.versions.keys()), new Set(b.versions.keys())).length,
    added_edges: added.length,
    removed_edges: removed.length,
    added: added.slice(0, 8),
    removed: removed.slice(0, 8),
  }
}
