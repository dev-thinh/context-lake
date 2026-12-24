import type { Sql } from '../db/transaction.ts'
import { authorized } from '../auth/authorize.ts'
import { refresh } from '../sync/inbox.ts'

export type Freshness =
  | { mode: 'cached' }
  | { mode: 'bounded'; max_age_seconds: number }
  | { mode: 'verify_source'; resource_ids?: string[]; partitions?: string[] }

export type Source = {
  source_id: string
  epoch: string
  published_revision: string
  enrichment_revision: string
  coverage: 'complete' | 'partial' | 'unknown'
  covered_through: string | null
}
export type State = Source & {
  head: string
  local: boolean
  authorized: boolean
  valid: boolean
  stage: string | null
  fault: boolean
  domain_id: string
  parts: string[]
}

export type Warning = { code: string; source_id?: string; message?: string }

// Only this exception permits the transport to commit a queued refresh.
// A retry must acquire a new DB snapshot to see anything the worker published.
export class RefreshRequired extends Error {
  constructor() {
    super('FRESHNESS_UNMET')
  }
}

export function stale(source: Source, seconds: number, now: number) {
  const age = source.covered_through ? now - Date.parse(source.covered_through) : NaN
  return source.coverage !== 'complete' || !(age >= 0 && age <= seconds * 1000)
}

export async function freshness(
  db: Sql,
  workspace: string | undefined,
  sources: State[],
  request: Freshness,
  pinned: Set<string>,
  now: number,
) {
  const warnings: Warning[] = []
  if (request.mode === 'bounded') {
    const late = sources.filter((s) => stale(s, request.max_age_seconds, now))
    if (late.length) {
      let queued = false
      for (const s of late) {
        if (
          !workspace ||
          s.local ||
          !s.stage ||
          ['cancelled', 'failed'].includes(s.stage) ||
          pinned.has(s.source_id)
        )
          continue
        const target = { source: s.source_id, workspace, domain: s.domain_id }
        if (!(await authorized(db, target, 'sync'))) continue
        // Coalesce with outstanding work, including requests from other actors.
        // Never block a reader on a worker lease or wait inside REPEATABLE READ.
        const idle = await db.query(
          `select from lake.streams where source_id=$1 and received=finished and not paused
          and lease_until is null for update skip locked`,
          [s.source_id],
        )
        if (idle.rows.length) {
          await refresh(db, target, now)
          queued = true
        }
      }
      if (queued) throw new RefreshRequired()
      throw Error('FRESHNESS_UNMET')
    }
  }
  for (const s of sources) {
    if (s.coverage !== 'complete') warnings.push({ source_id: s.source_id, code: 'PARTIAL_COVERAGE' })
    else if (s.fault) warnings.push({ source_id: s.source_id, code: 'SOURCE_UNAVAILABLE' })
  }
  return warnings
}
