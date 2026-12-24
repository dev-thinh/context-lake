import { countBodyTokens } from '../chunking/tokenizer.ts'

export type Citation = {
  id: string
  source: string
  epoch: string
  revision: string
  resource: string
  version: string
  nativeRef: string
  observedAt: string
  kind: string
  field: string
  locator: string
  parent: string
  start: number
  end: number
  parser: string
}

export type Row = { citation: Citation; body: string }
export function pack(rows: Row[], budget: number, missing: boolean) {
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > 8192) throw Error('invalid_budget')
  const items: (Citation & { text: string; truncated: boolean })[] = []
  const result = { items, limited: missing, warnings: ['cached'] }
  const fits = () => countBodyTokens(JSON.stringify(result)) <= budget
  if (!fits()) throw Error('budget_too_small')
  for (const { citation, body } of rows) {
    const entry = { ...citation, text: body, truncated: false }
    items.push(entry)
    if (fits()) continue
    result.limited = entry.truncated = true
    // Keep the locator of the full occurrence, and report the returned subrange separately.
    let lo = 0,
      hi = body.length
    const prefix = (size: number) => {
      const stop = /[\udc00-\udfff]/.test(body.charAt(size)) ? size - 1 : size
      entry.text = body.slice(0, stop)
      entry.end = entry.start + stop
    }
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      prefix(mid)
      if (fits()) lo = mid
      else hi = mid - 1
    }
    prefix(lo)
    if (!entry.text.trim()) items.pop()
    break
  }
  while (items.length && !fits()) items.pop()
  if (!fits()) throw Error('budget_too_small')
  return result
}
