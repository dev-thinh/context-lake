import { countBodyTokens } from './tokenizer.ts'

// Keep a split off the middle of a UTF-16 surrogate pair. Token counts are
// always measured on the original slice, never estimated from its length.
function boundary(text: string, end: number) {
  return /[\udc00-\udfff]/.test(text.charAt(end)) ? end - 1 : end
}

function fit(text: string, start: number, end: number, target: number, max: number) {
  let low = start
  let measured = 0
  let high = end
  let probe = Math.min(start + 2048, end)
  while (low < high) {
    const cut = boundary(text, probe)
    if (cut <= low) break
    const tokens = countBodyTokens(text.slice(start, cut))
    if (tokens <= max) {
      low = cut
      measured = tokens
      if (cut === end) break
      if (tokens >= target) {
        // A probe can stop just short of the end of a fitting section.
        if (high === end && end - cut <= cut - start) {
          const whole = countBodyTokens(text.slice(start, end))
          if (whole <= max) return { limit: end, measured: whole }
        }
        break
      }
      probe = Math.min(high, start + 2 * (cut - start))
    } else {
      high = cut - 1
      probe = Math.ceil((low + high) / 2)
    }
  }
  if (low === start) throw Error('unsplittable_token')
  return { limit: low, measured }
}

export function* split(
  text: string,
  range: { start: number; end: number; statements?: number[] },
  type: 'script' | 'script-text' | 'prose' | 'json' | 'record',
) {
  const prose = type === 'prose'
  const code = type === 'script' || type === 'script-text'
  const target = prose ? 320 : code ? 288 : type === 'json' ? 256 : 192
  const max = prose || code ? 416 : 384
  let start = range.start
  let consumed = start
  while (consumed < range.end) {
    const { limit, measured } = fit(text, start, range.end, target, max)
    let end = limit
    let next = end
    if (limit < range.end) {
      const part = text.slice(start, limit)
      const sentences = code
        ? []
        : Array.from(
            part.matchAll(/(?<![.!?。！？])[.!?。！？]+[”’"')\]]*\s+/gu),
            (m) => start + m.index + m[0].length,
          )
      const statement = range.statements?.findLast((x) => x <= limit && x > consumed)
      const line = start + part.lastIndexOf('\n') + 1
      const word = start + part.lastIndexOf(' ') + 1
      end = statement ?? sentences.at(-1) ?? (line > consumed ? line : word)
      if (end <= consumed || !text.slice(start, end).trim() || countBodyTokens(text.slice(start, end)) > max)
        end = limit
      next = end
      // Only complete, newly consumed sentences can overlap the next chunk.
      if (prose && end === sentences.at(-1)) {
        for (let i = sentences.length - 2; i >= 0; i--) {
          const p = sentences[i]
          if (p <= consumed || countBodyTokens(text.slice(p, end)) > 48) break
          next = p
        }
      }
    }
    if (end <= consumed) throw Error('chunk_no_progress')
    const body = text.slice(start, end)
    const tokens = body.trim() ? (end === limit ? measured : countBodyTokens(body)) : 0
    if (tokens) yield { start, end, text: body, tokens }
    consumed = end
    start = next
  }
}
