import type { Change } from '../resources/normalize.ts'
import type { Registration } from '../connectors/registry.ts'
import { head } from '../publish/commit.ts'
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
  expected(target: Target, scan: Scan, entry: Registration): ReadonlyMap<string, string>
  commit?(db: Sql, l: Lease, t: Target, base: string, changes: Change[], scan: Scan): Promise<string[]>
}
type PartState = { checkpoint: Checkpoint | null; manifest: Record<string, string> }
async function partition(
  tx: Transaction,
  env: Worker,
  l: Lease,
  part: Lease['selection'][number],
  last: boolean,
) {
  const now = () => env.clock.now()
  const args = [l.source_id, l.epoch, part.partition]
  let base = '0'
  const current = await tx(async (db) => {
    await fence(db, l, now())
    if (env.commit) base = await head(db, { sourceId: l.source_id, epoch: l.epoch })
    return (
      await db.query<PartState>(
        `update lake.sync_parts set progress=0 where source_id=$1 and epoch=$2 and partition=$3 and fingerprint=$4 returning checkpoint,manifest`,
        [...args, l.fingerprint],
      )
    ).rows[0]
  })
  ensure(current, 'scope_changed')
  const before = async () => {
    await tx((db) => fence(db, l, now()))
    ensure(now() < l.deadline && l.used.requests < l.limit.requests && l.used.bytes < l.limit.bytes, 'budget')
    l.used.requests++
    return l.limit.bytes - l.used.bytes
  }
  const charge = (bytes: number) => {
    if (bytes > l.limit.bytes - l.used.bytes) {
      l.used.bytes = l.limit.bytes
      throw new ConnectorError('budget')
    }
    l.used.bytes += bytes
  }
  const includes =
    part.partition === 'sys_script_include' && part.filterId === 'itsm-core'
      ? await tx(async (db) =>
          (
            await db.query<{ name: string }>(
              `select distinct substr(g.term,9) as name from lake.graph_refs g
      join lake.graph_versions v using(tenant_id,source_id,epoch,resource_id,version_id)
      join lake.resources r using(tenant_id,source_id,epoch,resource_id)
      where g.source_id=$1 and g.epoch=$2 and v.active and g.relation='calls'
      and g.namespace='local' and g.method='ast' and r.kind<>'script_include' and g.term like 'include/%'
      order by name`,
              [l.source_id, l.epoch],
            )
          ).rows.map((r) => r.name),
        )
      : undefined
  const entry = await open(l, env, { before, charge, includes })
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
    if (env.commit) return fn() // ServiceNow meters each physical request, including OAuth and retries.
    await before()
    const value = await fn()
    charge(Buffer.byteLength(JSON.stringify(value)))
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
      validateRows: (rows, target) => checkedRows(rows, target, { ...profile, now: now() }),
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
  const batch = normalizePages(pages, t, { ...profile, now: now() }, sdk.verifyPages)
  ensure(batch.checkpoint && batch.coverage === 'complete', 'incomplete')
  const expected = env.expected(t, scan, entry)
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
    if (env.commit) {
      const deleted = await env.commit(
        db,
        l,
        t,
        base,
        batch.changes.filter((c) => !l.requested_id || c.key.externalId === l.requested_id),
        scan,
      )
      for (const key of deleted) delete manifest[key]
    }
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
    if (last) await finish(db, l, now())
  })
}

export async function runNext(tx: Transaction, env: Worker, limits?: Limits, scheduled = true) {
  const now = () => env.clock.now()
  const l = await tx(async (db) => {
    if (scheduled) await schedule(db, now())
    return claim(db, now(), limits)
  })
  if (!l) return
  let part = ''
  try {
    // Direct script dependencies must be collected after the rules that declare calls.
    const ordered = l.selection.filter((p) => !l.completed?.includes(p.partition))
    if (!ordered.length) ordered.push(l.selection.at(-1)!)
    if (l.selection.every((p) => p.filterId === 'itsm-core')) {
      const order = ['sys_db_object', 'sys_dictionary', 'sys_script']
      const rank = (p: string) => (p === 'sys_script_include' ? 10 : order.includes(p) ? order.indexOf(p) : 5)
      ordered.sort((a, b) => rank(a.partition) - rank(b.partition))
    }
    for (const p of ordered) {
      part = p.partition
      await partition(tx, env, l, p, p === ordered.at(-1))
    }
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
        if (err.code === 'auth')
          await db.query(
            `update lake.connections set state='failed',verified_version=null,verified_until=null,probe_hash=null,events=false
 where connection_id=$1 and config_version=$2`,
            [l.connection_id, l.config_version],
          )
      })
    } catch (stale) {
      if (stale instanceof ConnectorError && stale.code === 'cancelled') return 'stale'
      throw stale
    }
    return err.code
  }
}
