import type { Sql } from '../db/transaction.ts'
import type { Target, Page, Scan, Checkpoint, Mode } from '../sources/contract.ts'
import type { Profile } from '../resources/validate.ts'
import { checkedRows, digest, normalizePages } from '../resources/normalize.ts'
import { createSdk, type Core } from '../connectors/sdk.ts'
import { ConnectorError, ensure, sourceError } from '../connectors/validation.ts'
import { open, pin, type Environment } from '../connections/discover.ts'
import { claim, fence, finish, type Lease, type Limits } from './lease.ts'
import { schedule } from './inbox.ts'

export type Transaction = <T>(fn: (db: Sql) => Promise<T>) => Promise<T>
export type Worker = Environment & {
  profile(target: Target): Profile
  core: Pick<Core, 'verifyCompletion' | 'current'>
  // Independent expected versions for this exact window (fixture oracle in P2).
  expected(target: Target, scan: Scan): ReadonlyMap<string, string>
}
type PartState = { checkpoint: Checkpoint | null; manifest: Record<string, string> }
async function partition(tx: Transaction, env: Worker, l: Lease, part: Lease['selection'][number]) {
  const now = () => env.clock.now()
  const args = [l.source_id, l.epoch, part.partition]
  const current = await tx(async (db) => {
    await fence(db, l, now())
    return (
      await db.query<PartState>(
        `update lake.sync_parts set progress=0 where source_id=$1 and epoch=$2 and partition=$3 and fingerprint=$4 returning checkpoint,manifest`,
        [...args, l.fingerprint],
      )
    ).rows[0]
  })
  ensure(current, 'scope_changed')
  const entry = await open(l, env)
  const t: Target = {
    tenantId: l.tenant_id,
    sourceId: l.source_id,
    epoch: l.epoch,
    connectionId: l.connection_id,
    configVersion: l.config_version,
    accessDomainId: l.permission_domain,
    deadlineMs: l.deadline,
    maxBytes: l.limit.bytes - l.used.bytes,
    maxRows: 50000,
    signal: new AbortController().signal,
    partition: part.partition,
    fields: part.fields,
    filterVersion: part.filterId ?? 'none',
    scopeDigest: l.fingerprint,
  }
  const profile = env.profile(t)
  const meter = async <T>(fn: () => Promise<T>) => {
    await tx((db) => fence(db, l, now()))
    ensure(l.used.requests < l.limit.requests && l.used.bytes < l.limit.bytes, 'budget')
    l.used.requests++
    const value = await fn()
    const bytes = Buffer.byteLength(JSON.stringify(value))
    if (bytes > l.limit.bytes - l.used.bytes) {
      l.used.bytes = l.limit.bytes
      throw new ConnectorError('budget')
    }
    l.used.bytes += bytes
    return value
  }
  const adapter = entry.adapter
  const controller = new AbortController()
  let stop: () => void = () => {}
  const timeout = new Promise<never>((_, reject) => {
    stop = env.clock.schedule(
      () => {
        controller.abort()
        reject(new ConnectorError('budget'))
      },
      Math.max(0, l.deadline - now()),
    )
  })
  const probe = await Promise.race([
    meter(() => adapter.probe({ ...t, signal: controller.signal })),
    timeout,
  ]).finally(() => stop())
  ensure(
    probe.containerId === l.external_container_id && pin(entry, probe.scopeDigest) === l.probe_hash,
    'scope_changed',
  )
  const sdk = createSdk(
    {
      ...entry,
      adapter: {
        ...adapter,
        begin: (b, m, c) => meter(() => adapter.begin(b, m, c)),
        scan: (b, s) =>
          meter(() =>
            adapter.scan({ ...b, maxBytes: Math.min(b.maxBytes, l.limit.bytes - l.used.bytes) }, s),
          ),
      },
    },
    t,
    {
      ...env.core,
      clock: env.clock,
      allowedFields: () => [],
      validateRows: (rows, target) => checkedRows(rows, target, profile),
    },
  )
  const delta = !l.force_full && !l.requested_id && current.checkpoint && sdk.capabilities.delta
  const mode: Mode = !current.checkpoint
    ? 'initial'
    : delta
      ? 'delta'
      : sdk.capabilities.inventory
        ? 'reconcile'
        : 'full'
  const from = delta ? current.checkpoint! : undefined
  const window = await sdk.begin(mode, from)
  if (from) ensure(window.lower && Date.parse(window.lower) < Date.parse(from.coveredThrough), 'bad_cursor')
  if (current.checkpoint)
    ensure(Date.parse(window.upper) >= Date.parse(current.checkpoint.coveredThrough), 'bad_cursor')
  let scan: Scan = { mode, window, ...(from ? { from } : {}) }
  const pages: Page[] = []
  while (true) {
    const page = await sdk.scan(scan)
    pages.push(page)
    if (page.state === 'partial') throw new ConnectorError(page.faults[0].code, page.faults[0].retryAfterMs)
    if (page.state === 'complete') break
    await tx(async (db) => {
      await fence(db, l, now())
      await db.query(
        'update lake.sync_parts set progress=$4 where source_id=$1 and epoch=$2 and partition=$3',
        [...args, pages.length],
      )
    })
    scan = { ...scan, page: page.nextPage }
  }
  const batch = normalizePages(pages, t, profile, sdk.verifyPages)
  ensure(batch.checkpoint && batch.coverage === 'complete', 'incomplete')
  const expected = env.expected(t, scan)
  ensure(expected.size === batch.changes.length, 'incomplete')
  // The P2 test writer stores hashes only. Inventory removal needs a verified snapshot.
  const replace = !delta && !l.requested_id && sdk.capabilities.inventory && window.consistency === 'snapshot'
  const manifest: Record<string, string> = replace ? {} : { ...current.manifest }
  for (const change of batch.changes) {
    ensure(change.op !== 'unavailable', 'incomplete')
    const key = change.key.externalId
    ensure(expected.get(key) === change.proof.nativeVersion, 'incomplete')
    if (l.requested_id && key !== l.requested_id) continue
    const index = digest([change.key.kind, key])
    if (change.op === 'delete') delete manifest[index]
    else manifest[index] = change.hashes.record
  }
  if (l.requested_id) ensure(expected.has(l.requested_id), 'incomplete')
  await tx(async (db) => {
    await fence(db, l, now())
    const saved = await db.query(
      `update lake.sync_parts set manifest=$4,checkpoint=case when $5 then checkpoint else $6::jsonb end,
 coverage=case when $5 then coverage else 'complete' end,success_ms=case when $5 then success_ms else $7 end,progress=0
 where source_id=$1 and epoch=$2 and partition=$3 and fingerprint=$8 returning partition`,
      [
        ...args,
        JSON.stringify(manifest),
        !!l.requested_id,
        JSON.stringify(batch.checkpoint),
        now(),
        l.fingerprint,
      ],
    )
    ensure(saved.rows.length, 'scope_changed')
    await fence(db, l, now())
  })
}

export async function runNext(tx: Transaction, env: Worker, limits?: Limits) {
  const now = () => env.clock.now()
  const l = await tx(async (db) => {
    await schedule(db, now())
    return claim(db, now(), limits)
  })
  if (!l) return
  let part = ''
  try {
    for (const p of l.selection) {
      part = p.partition
      await partition(tx, env, l, p)
    }
    await tx((db) => finish(db, l, now()))
    return 'complete'
  } catch (e) {
    const err = e instanceof ConnectorError ? e : sourceError(e)
    if (err.code === 'cancelled') return 'stale'
    try {
      await tx(async (db) => {
        await fence(db, l, now())
        const coverage = ['forbidden', 'auth', 'scope_changed', 'incomplete'].includes(err.code)
          ? 'unknown'
          : 'partial'
        await db.query(
          `update lake.sync_parts set coverage=$4,progress=0 where source_id=$1 and epoch=$2 and partition=$3`,
          [l.source_id, l.epoch, part, coverage],
        )
        await finish(db, l, now(), err)
      })
    } catch (stale) {
      if (stale instanceof ConnectorError && stale.code === 'cancelled') return 'stale'
      throw stale
    }
    return err.code
  }
}
