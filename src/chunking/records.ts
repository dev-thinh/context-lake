// The file parser has already validated and canonicalized this JSON. Walk the
// serialized shape in order, retaining punctuation so every span is a slice
// of the same field even when strings contain escapes or duplicate values.
export function jsonRanges(text: string, root: string) {
  const ranges: { start: number; end: number; pointer: string }[] = []
  let offset = 0
  function visit(value: unknown, pointer: string, start: number) {
    if (value && typeof value === 'object' && Object.keys(value).length) {
      offset++ // opening brace or bracket
      for (const [i, [key, child]] of Object.entries(value).entries()) {
        if (i) offset++ // comma
        const from = i ? offset : start
        if (!Array.isArray(value)) offset += JSON.stringify(key).length + 1
        visit(child, pointer + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'), from)
      }
      offset++
      ranges.at(-1)!.end = offset
    } else {
      offset += JSON.stringify(value).length
      if (ranges.length) ranges.at(-1)!.end = start
      ranges.push({ start, end: offset, pointer })
    }
  }
  const data = JSON.parse(text)
  if (JSON.stringify(data) !== text) throw Error('noncanonical_json')
  visit(data, root, 0)
  return ranges
}
