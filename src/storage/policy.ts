export type StoragePolicy = {
  storage?: 'inline' | 'auto' | 'object' | 'reference' | 'exclude'
  maxInlineBytes?: number
  verifyReference?: (id: string) => boolean
}

export function externalize(spec: StoragePolicy & { alias?: boolean }, value: unknown) {
  const mode = spec.storage ?? 'auto'
  const limit = spec.maxInlineBytes ?? 4096
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 4096 ||
    !['inline', 'reference', 'auto', 'object'].includes(mode)
  )
    throw Error('invalid_storage')
  if (mode === 'reference' && (typeof value !== 'string' || spec.verifyReference?.(value) !== true))
    throw Error('invalid_reference')
  if (value === null && mode === 'object') return false
  const large = Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value)) > limit
  const object = mode === 'object' || (large && mode === 'auto')
  if (object && (spec.alias || typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value)))
    throw Error('invalid_storage')
  if (!object && large) throw Error('inline_limit')
  return object
}
