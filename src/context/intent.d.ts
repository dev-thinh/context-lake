export type FieldIntent = { table: string; field: string; fields?: string[] }
export function fieldIntent(question: string): FieldIntent | undefined
