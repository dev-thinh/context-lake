import type { Sql } from '../db/transaction.ts'
import type { Freshness, State, Warning } from './freshness.ts'

// For files the published local manifest is authoritative. A remote checkpoint
// cannot stand in for a direct provider read. Never upgrade whole-source coverage.
export async function verify(
  db: Sql,
  workspace: string | undefined,
  sources: State[],
  request: Extract<Freshness, { mode: 'verify_source' }>,
  now: number,
): Promise<Warning[]> {
  const requested = new Set(request.resource_ids ?? [])
  const parts = new Set(request.partitions ?? [])
  if (!requested.size && !parts.size) throw Error('INVALID_REQUEST')
  const verified = new Map<State, string[]>()
  function confirm(s: State, id: string) {
    if (!s.local) throw Error('UNSUPPORTED_CAPABILITY')
    if (s.head !== s.published_revision || s.coverage !== 'complete') throw Error('FRESHNESS_UNMET')
    verified.set(s, [...(verified.get(s) ?? []), id])
  }
  for (const part of parts) {
    const candidates = sources.filter((s) => s.parts.includes(part))
    if (!candidates.length) throw Error('UNSUPPORTED_CAPABILITY')
    for (const s of candidates) confirm(s, part)
  }
  if (requested.size) {
    const { rows } = await db.query<{ source: string; id: string }>(
      `select item->>'source' as source,item->>'id' as id from lake.context_graph($1,$2)
      where item->>'id'=any($3::text[])`,
      [workspace, JSON.stringify(sources), [...requested]],
    )
    for (const { source, id } of rows) {
      confirm(sources.find((s) => s.source_id === source)!, id)
      requested.delete(id)
    }
    if (requested.size) throw Error('NOT_FOUND')
  }
  return [...verified].map(([s, targets]) => ({
    source_id: s.source_id,
    code: 'VERIFIED_SCOPE',
    message: JSON.stringify({ observed_at: new Date(now).toISOString(), targets }),
  }))
}
