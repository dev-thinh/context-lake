// Parse only the left side. Values (including javascript:) are never evaluated.
// Preserve separators for condition evidence. A doubled caret is a literal.
const left =
  /^([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)*)(ISNOTEMPTY|ISEMPTY|ISNOTNULL|ISNULL|VALCHANGES|CHANGESFROM|CHANGESTO|CHANGES|NOT LIKE|NOT IN|NOTON|STARTSWITH|ENDSWITH|LIKE|IN|ON|BETWEEN|DYNAMIC|RELATIVE|SAMEAS|NSAMEAS|GT_FIELD|LT_FIELD|GT_OR_EQUALS_FIELD|LT_OR_EQUALS_FIELD|INSTANCEOF|ANYTHING|EMPTYSTRING|!=|>=|<=|=|>|<)([\s\S]*)$/
export function encoded(raw: string, template = false) {
  const clauses: {
    field: string
    operator: string
    join: string
    start: number
    end: number
    value: string
  }[] = []
  let incomplete = false
  if (raw.length > 262144) return { clauses, incomplete: true }
  for (const match of raw.matchAll(/(?:[^^]|\^\^)+/g)) {
    let part = match[0]
    if (part === 'EQ' || /^(ORDERBY|GROUPBY)/.test(part)) continue
    const join = /^(OR|NQ)/.exec(part)?.[1] ?? 'AND'
    if (join !== 'AND') part = part.slice(2)
    const hit = left.exec(part)
    if (!hit || (template && (hit[2] !== '=' || hit[1].includes('.') || join !== 'AND'))) {
      incomplete = true
      continue
    }
    if (clauses.length >= 512) {
      incomplete = true
      break
    }
    if (hit[3].includes('javascript:')) incomplete = true
    clauses.push({
      field: hit[1],
      operator: hit[2],
      join,
      start: match.index!,
      end: match.index! + match[0].length,
      value: hit[3],
    })
  }
  return { clauses, incomplete }
}
