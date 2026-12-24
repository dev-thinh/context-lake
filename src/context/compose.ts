import type { Sql } from '../db/transaction.ts'
import type { Snapshot } from './resolve.ts'
import { countBodyTokens } from '../chunking/tokenizer.ts'

// The document and its policy warnings have already been budgeted. Personal
// data can consume only the remainder and never participates in authorization.
export async function compose(db: Sql, pin: Snapshot, resource: string, shared: object, budget: number) {
  const result = { shared, annotations: [] as object[], files: [] as object[], truncated: false }
  const fits = () => countBodyTokens(JSON.stringify(result)) <= budget
  if (!fits()) throw Error('INVALID_REQUEST')
  if (!pin.include_personal) return result
  const notes = await db.query(
    `select entry_id as annotation_id,payload from lake.personal
    where category='annotations' and workspace_id is not distinct from $1 and refs @> array[$2::uuid]
    and lake.targets_visible(workspace_id,personal,refs) order by entry_id limit 101`,
    [pin.workspace_id, resource],
  )
  for (const row of notes.rows) {
    result.annotations.push({ annotation_id: row.annotation_id, ...(row.payload as object) })
    if (result.annotations.length > 100 || !fits()) {
      result.annotations.pop()
      result.truncated = true
      return result
    }
  }
  const files = await db.query(
    `select file_id,name,body as text,expires_at from lake.session_files
    where workspace_id is not distinct from $1 and expires_at>clock_timestamp()
    order by expires_at,file_id limit 101`,
    [pin.workspace_id],
  )
  for (const file of files.rows) {
    result.files.push(file)
    if (result.files.length > 100 || !fits()) {
      result.files.pop()
      result.truncated = true
      break
    }
  }
  return result
}
