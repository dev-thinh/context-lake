import { createHash } from 'node:crypto'

export type Selection = Readonly<{ partition: string; fields: readonly string[]; filterId?: string }>

function valid(value: string) {
  return typeof value === 'string' && value.trim() !== '' && value.length <= 160 && !/[\0*]/.test(value)
}

export function canonicalSelection(selection: readonly Selection[]) {
  if (
    !Array.isArray(selection) ||
    !selection.length ||
    selection.length > 100 ||
    new Set(selection.map((p) => p.partition)).size !== selection.length
  )
    throw new Error('invalid_selection')
  return selection
    .map(({ partition, fields, filterId }) => {
      if (
        !valid(partition) ||
        (filterId !== undefined && !valid(filterId)) ||
        !Array.isArray(fields) ||
        !fields.length ||
        fields.length > 200 ||
        !fields.every(valid) ||
        new Set(fields).size !== fields.length
      )
        throw new Error('invalid_selection')
      return { partition, fields: [...fields].sort(), filterId }
    })
    .sort((a, b) => (a.partition < b.partition ? -1 : 1))
}

export function selectorKey(selection: readonly Selection[]) {
  return createHash('sha256')
    .update(JSON.stringify(['v1', canonicalSelection(selection)]))
    .digest('hex')
}
