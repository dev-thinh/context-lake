import { encoded } from './encoded.ts'
type Truth = boolean | null
export type Values = Record<string, string | number | boolean | null>
const and = (a: Truth, b: Truth): Truth =>
  a === false || b === false ? false : a === null || b === null ? null : true
const or = (a: Truth, b: Truth): Truth =>
  a === true || b === true ? true : a === null || b === null ? null : false
// Evaluate supplied literals only. A missing field is unknown, distinct from an explicit blank.
export function evaluate(filter: string, current: Values, previous: Values = {}): Truth {
  if (filter === '') return true
  const { clauses, incomplete } = encoded(filter)
  if (incomplete || !clauses.length) return null
  function test({ field, operator, value }: (typeof clauses)[number]): Truth {
    if (!Object.hasOwn(current, field)) return null
    const text = String(current[field] ?? '')
    const old = String(previous[field] ?? '')
    const v = value.replaceAll('^^', '^')
    switch (operator) {
      case '=':
        return text === v
      case '!=':
        return text !== v
      case 'LIKE':
      case 'NOT LIKE':
        return text.includes(v) === (operator === 'LIKE')
      case 'STARTSWITH':
        return text.startsWith(v)
      case 'ENDSWITH':
        return text.endsWith(v)
      case 'SAMEAS':
      case 'NSAMEAS':
        return Object.hasOwn(current, v)
          ? (text === String(current[v] ?? '')) === (operator === 'SAMEAS')
          : null
      case 'IN':
        return v.split(',').includes(text)
      case 'NOT IN':
        return !v.split(',').includes(text)
      case 'ISEMPTY':
      case 'ISNULL':
      case 'EMPTYSTRING':
        return text === ''
      case 'ISNOTEMPTY':
      case 'ISNOTNULL':
        return text !== ''
      case 'VALCHANGES':
      case 'CHANGES':
      case 'CHANGESFROM':
      case 'CHANGESTO':
        if (!Object.hasOwn(previous, field)) return null
        return (
          old !== text &&
          (operator === 'CHANGESFROM' ? old === v : operator === 'CHANGESTO' ? text === v : true)
        )
      case '>':
      case '<':
      case '>=':
      case '<=': {
        if (![text, v].every((x) => /^-?\d+(\.\d+)?$/.test(x) && Number.isFinite(+x))) return null
        return operator === '>'
          ? +text > +v
          : operator === '<'
            ? +text < +v
            : operator === '>='
              ? +text >= +v
              : +text <= +v
      }
      default:
        return null
    }
  }
  let result: Truth = false,
    group: Truth = true,
    part: Truth = test(clauses[0])
  for (const c of clauses.slice(1)) {
    if (c.join === 'OR') {
      part = or(part, test(c))
      continue
    }
    group = and(group, part)
    if (c.join === 'NQ') {
      result = or(result, group)
      group = true
    }
    part = test(c)
  }
  return or(result, and(group, part))
}
// Prove a contradiction only on mandatory predicates. Unsupported constraints stay unknown.
export function overlap(a: string | undefined, b: string | undefined) {
  if (a === undefined || b === undefined) return 'unknown'
  const all = [a, b].filter((x) => x !== '').map((x) => encoded(x))
  if (all.some((f) => f.incomplete || !f.clauses.length || f.clauses.some((c) => c.join === 'NQ')))
    return 'unknown'
  const domains = new Map<string, { allow?: string[]; deny: Set<string> }>()
  let unknown = false
  for (const f of all)
    for (const [i, c] of f.clauses.entries()) {
      if (c.join === 'OR' || f.clauses[i + 1]?.join === 'OR') {
        unknown = true
        continue
      }
      const d = domains.get(c.field) ?? { allow: undefined, deny: new Set<string>() }
      const value = c.value.replaceAll('^^', '^')
      const v =
        c.operator.includes('EMPTY') || c.operator.endsWith('NULL')
          ? ['']
          : c.operator.endsWith('IN')
            ? value.split(',')
            : [value]
      if (['ISEMPTY', 'ISNULL', 'EMPTYSTRING', '=', 'IN'].includes(c.operator))
        d.allow = d.allow ? d.allow.filter((x) => v.includes(x)) : v
      else if (['ISNOTEMPTY', 'ISNOTNULL', '!=', 'NOT IN'].includes(c.operator))
        for (const x of v) d.deny.add(x)
      else unknown = true
      domains.set(c.field, d)
    }
  for (const d of domains.values()) if (d.allow?.every((x) => d.deny.has(x))) return 'disjoint'
  return unknown ? 'unknown' : 'compatible'
}
// Iterative Kosaraju. Cyclic reads/writes indicate review candidates, not runtime recursion.
export function components(edges: string[][]) {
  const out = new Map<string, string[]>(),
    rev = new Map<string, string[]>()
  function push(m: Map<string, string[]>, a: string, b: string) {
    if (!m.has(a)) m.set(a, [])
    m.get(a)!.push(b)
  }
  for (const [a, b] of edges) {
    push(out, a, b)
    push(rev, b, a)
  }
  const seen = new Set<string>(),
    order: string[] = [],
    cycles: string[][] = []
  for (const root of out.keys()) {
    const stack: [string, boolean][] = [[root, false]]
    while (stack.length) {
      const [id, done] = stack.pop()!
      if (done) {
        order.push(id)
        continue
      }
      if (seen.has(id)) continue
      seen.add(id)
      stack.push([id, true])
      for (const n of out.get(id) ?? []) if (!seen.has(n)) stack.push([n, false])
    }
  }
  seen.clear()
  for (const root of order.reverse()) {
    if (seen.has(root)) continue
    const stack = [root],
      group: string[] = []
    while (stack.length) {
      const id = stack.pop()!
      if (seen.has(id)) continue
      seen.add(id)
      group.push(id)
      for (const n of rev.get(id) ?? []) stack.push(n)
    }
    if (group.length > 1 || out.get(root)?.includes(root)) cycles.push(group.sort())
  }
  return cycles
}
