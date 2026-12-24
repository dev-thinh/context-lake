import { createHash } from 'node:crypto'
import { scriptFields } from '../graph/structure.ts'
import { jsonRanges } from './records.ts'
import { scriptRanges } from './script.ts'
import { split } from './split.ts'
import { tokenizerVersion } from './tokenizer.ts'
export { countBodyTokens, countTokens } from './tokenizer.ts'

export type Chunk = {
  field: string
  ordinal: number
  text: string
  locator: string
  parent: string
  start: number
  end: number
  tokens: number
  hash: string
  parser: string
}

function ranges(kind: string, field: string, text: string, location: unknown) {
  const whole = [{ start: 0, end: text.length }]
  if (kind === 'section') {
    if (field === 'body' && text.startsWith('{')) {
      const root =
        typeof location === 'string' && /^\/(?:(?:result|nodes)\/)?\d+$/.test(location) ? location : ''
      try {
        return { type: 'json', spans: jsonRanges(text, root) } as const
      } catch {
        // A Markdown paragraph may itself start with a brace.
        if (root) throw Error('invalid_json_section')
      }
    }
    return { type: 'prose', spans: whole } as const
  }
  if (scriptFields.includes(field)) {
    const spans = scriptRanges(text)
    return spans ? ({ type: 'script', spans } as const) : ({ type: 'script-text', spans: whole } as const)
  }
  return { type: 'record', spans: whole } as const
}

// Offsets are half-open UTF-16 positions in the normalized field. The parent
// never incorporates another field's heading, label, or script contents.
export function chunks(kind: string, fields: Record<string, unknown>, locator: string): Chunk[] {
  const result: Chunk[] = []
  for (const field of Object.keys(fields).sort()) {
    const value = fields[field]
    if (field === 'location' || field === 'links' || typeof value !== 'string' || !value.trim()) continue
    const { type, spans } = ranges(kind, field, value, fields.location)
    const parent = locator.replace(/#L\d+-L\d+$/, '') + '/' + field
    let ordinal = 0
    for (const span of spans) {
      const path = 'pointer' in span ? String(span.pointer) : ''
      const source = path || locator + '#' + field
      for (const part of split(value, span, type)) {
        result.push({
          ...part,
          field,
          ordinal: ordinal++,
          parent: path ? path.slice(0, path.lastIndexOf('/')) || parent : parent,
          locator: source + '@' + part.start + '-' + part.end,
          parser: type + '-v1/' + tokenizerVersion,
          hash: createHash('sha256').update(part.text).digest('hex'),
        })
      }
    }
  }
  return result
}
