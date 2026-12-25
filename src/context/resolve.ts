import { randomBytes } from 'node:crypto'
import { collections } from '../personal/settings.ts'
import { decisions } from './developer.ts'
import type { Sql, Principal } from '../db/transaction.ts'
import { freshness, type Freshness, type State, type Source, type Warning } from './freshness.ts'
import { verify } from './verify.ts'

type Selector = { source_id: string; mode: 'latest' | 'pin'; epoch?: string; published_revision?: string }
type Request = {
  workspace_id?: string
  include_personal: boolean
  sources: Selector[]
  freshness: Freshness
  collection_ids?: string[]
}
type Context = {
  workspace_id?: string
  include_personal: boolean
  sources: Source[]
  projection: string
  summary: { source: string; count: number; kinds: string[] }[]
  stamps: { stamp: string; mapping: string | null }[]
  decisions?: (string | null)[]
  warnings: Warning[]
  ranking: string
}
export type Snapshot = Context & { snapshot_id: string; signing_key: string }
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const ranking = 'id-name-alias-fts-e5-rrf-v5'

async function stamps(db: Sql, sources: Source[]) {
  const { rows } = await db.query<{ stamp: string; mapping: string | null }>(
    `select stamp,mapping from lake.projection_changes where source_id=any($1::uuid[]) order by source_id`,
    [sources.map(s => s.source_id)],
  )
  return rows
}

async function readScope(
  db: Sql,
  actor: Principal,
  workspace: string | undefined,
  personal: boolean,
  selectors: { source_id: string }[],
  existing: boolean,
) {
  const denied = existing ? 'SNAPSHOT_INVALIDATED' : 'FORBIDDEN'
  if ((workspace !== undefined && !uuid.test(workspace)) || selectors.some((s) => !uuid.test(s.source_id)))
    throw Error(denied)
  const authorized = await db.query(
    `select from lake.principals p where p.principal_id=$1 and not p.locked
 and p.principal_id=current_setting('lake.actor_id')::uuid and p.tenant_id=$2
 and ($3::uuid is null or (current_setting('lake.shared_read',true)='on' and exists(
 select from lake.workspaces w where w.workspace_id=$3 and not w.personal))
 or exists(select from lake.memberships m where m.workspace_id=$3 and
 m.principal_id=p.principal_id and (m.expires_at is null or m.expires_at>statement_timestamp())))`,
    [actor.actorId, actor.tenantId, workspace],
  )
  if (!authorized.rows.length) throw Error(denied)
  const { rows } = await db.query<State>(`select * from lake.context_sources($1,$2,$3) limit 101`, [
    workspace,
    JSON.stringify(selectors),
    personal,
  ])
  const ids = new Set(selectors.map((s) => s.source_id))
  if (rows.length > 100) throw Error('QUOTA_EXCEEDED')
  if (selectors.some((s) => !rows.some((r) => r.source_id === s.source_id))) throw Error(denied)
  const states = existing ? rows.filter((r) => ids.has(r.source_id)) : rows
  if (states.some((r) => !r.authorized)) throw Error('AUTHZ_UNAVAILABLE')
  if (states.some((r) => !r.valid)) throw Error('SNAPSHOT_EXPIRED')
  return states.map((s) => ({
    ...s,
    covered_through: s.covered_through ? new Date(s.covered_through).toISOString() : null,
  }))
}
async function projection(db: Sql, workspace: string | undefined, sources: Source[]) {
  return (
    await db.query<{ hash: string; summary: Context['summary'] }>('select * from lake.projection_summary($1,$2)', [
      workspace,
      JSON.stringify(sources),
    ])
  ).rows[0]
}

// Called in a transaction on the primary at REPEATABLE READ.
export async function resolve(db: Sql, actor: Principal, input: Request) {
  const { workspace_id, include_personal } = input
  if (input.collection_ids?.length) {
    if (!include_personal) throw Error('INVALID_REQUEST')
    const extra = await collections(db, workspace_id, input.collection_ids)
    const explicit = new Set(input.sources.map((s) => s.source_id))
    input = {
      ...input,
      sources: [
        ...input.sources,
        ...extra
          .filter((id) => !explicit.has(id))
          .map((source_id) => ({ source_id, mode: 'latest' as const })),
      ],
    }
  }
  if (new Set(input.sources.map((s) => s.source_id)).size !== input.sources.length)
    throw Error('INVALID_REQUEST')
  const states = await readScope(db, actor, workspace_id, include_personal, input.sources, false)
  const verified = await decisions(db, states)
  const pinned = new Set(input.sources.filter((s) => s.mode === 'pin').map((s) => s.source_id))
  const now = Date.now()
  const warnings = await freshness(db, workspace_id, states, input.freshness, pinned, now)
  if (input.freshness.mode === 'verify_source')
    warnings.unshift(...(await verify(db, workspace_id, states, input.freshness, now)))
  const sources = states.map(
    ({ source_id, epoch, published_revision, enrichment_revision, coverage, covered_through }) => ({
      source_id,
      epoch,
      published_revision,
      enrichment_revision,
      coverage,
      covered_through,
    }),
  )
  const scope = {
    workspace_id,
    include_personal,
    sources,
    ranking,
    decisions: verified,
    stamps: await stamps(db, sources),
  }
  // Reuse only derived metadata after all current access and freshness checks.
  // The new pin still receives its own warnings, expiry and signing key.
  const { rows: [prior] } = await db.query<{ hash: string; summary: Context['summary'] }>(
    `select context->>'projection' as hash, context->'summary' as summary
     from lake.snapshots
     where tenant_id=$1 and actor_id=$2 and expires_at>statement_timestamp()
       and context - 'warnings' - 'projection' - 'summary' = $3::jsonb
     order by expires_at desc limit 1`,
    [actor.tenantId, actor.actorId, JSON.stringify(scope)],
  )
  const { hash, summary } = prior ?? await projection(db, workspace_id, sources)
  const context: Context = {
    ...scope,
    warnings: warnings.slice(0, 100),
    projection: hash,
    summary,
  }
  await db.query('delete from lake.snapshots where expires_at<=statement_timestamp()')
  const {
    rows: [row],
  } = await db.query<{ snapshot_id: string; expires_at: Date }>(
    `insert into lake.snapshots
 (tenant_id,actor_id,context,signing_key) values ($1,$2,$3,$4) returning snapshot_id,expires_at`,
    [actor.tenantId, actor.actorId, JSON.stringify(context), randomBytes(32).toString('hex')],
  )
  return {
    snapshot_id: row.snapshot_id,
    expires_at: new Date(row.expires_at).toISOString(),
    sources,
    warnings: context.warnings,
  }
}

export async function loadSnapshot(db: Sql, actor: Principal, snapshot_id: string): Promise<Snapshot> {
  if (!uuid.test(snapshot_id)) throw Error('SNAPSHOT_EXPIRED')
  const {
    rows: [row],
  } = await db.query<{ context: Context; signing_key: string }>(
    `select context,signing_key from lake.snapshots
 where tenant_id=$1 and actor_id=$2 and snapshot_id=$3 and expires_at>statement_timestamp()`,
    [actor.tenantId, actor.actorId, snapshot_id],
  )
  if (!row) throw Error('SNAPSHOT_EXPIRED')
  const c = row.context
  const current = await readScope(db, actor, c.workspace_id, c.include_personal, c.sources, true)
  const changes = await stamps(db, c.sources)
  const mappings = (rows: Context['stamps']) => JSON.stringify(rows.map(r => r.mapping).filter(Boolean))
  if (
    JSON.stringify(c.decisions ?? []) !== JSON.stringify(await decisions(db, current)) ||
    c.ranking !== ranking ||
    mappings(c.stamps) !== mappings(changes) ||
    // readScope and decisions above recheck expiring grants, ACLs, connections
    // and developer access even if there have been no writes since resolve.
    (JSON.stringify(c.stamps) !== JSON.stringify(changes) &&
      c.projection !== (await projection(db, c.workspace_id, c.sources)).hash)
  )
    throw Error('SNAPSHOT_INVALIDATED')
  for (const s of current)
    if (s.head !== s.published_revision && c.warnings.length < 100)
      c.warnings.push({ source_id: s.source_id, code: 'NEW_REVISION_AVAILABLE' })
  return { ...c, snapshot_id, signing_key: row.signing_key }
}
