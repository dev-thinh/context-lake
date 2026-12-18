import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import { vector } from '@electric-sql/pglite/vector'
import { migrate } from '../src/db/migrate.ts'
import { setPrincipal } from '../src/db/transaction.ts'
import { registerSource } from '../src/sources/registry.ts'
import { publish, head } from '../src/publish/commit.ts'
import { snapshot, type Graph } from '../src/graph/visibility.ts'
import type { Sample } from '../src/connectors/servicenow/pdi.ts'
import { ensure } from '../src/connectors/validation.ts'
import { contentDigest } from '../src/storage/contract.ts'

// No access to deployment DBs, stores, or credentials. Real metadata is discarded
// with this in-memory DB. The optional export receives only the reader projection.
export async function verifySamples(samples: Sample[][], exportGraph?: (graph: Graph) => Promise<void>) {
  const db = new PGlite({ extensions: { btree_gist, vector } })
  const tenantId = randomUUID(),
    actorId = randomUUID(),
    workspace = randomUUID()
  try {
    await migrate(db)
    await db.query('begin')
    await setPrincipal(db, { tenantId, actorId })
    await db.query('insert into lake.tenants values ($1)', [tenantId])
    await db.query("insert into lake.principals values ($1,$2,'fixture','reader')", [tenantId, actorId])
    await db.query('insert into lake.workspaces values ($1,$2)', [tenantId, workspace])
    await db.query('insert into lake.memberships values ($1,$2,$3)', [tenantId, workspace, actorId])
    const sources: string[] = []
    for (const parts of samples) {
      const connectionId = randomUUID(),
        domain = randomUUID(),
        containerId = randomUUID()
      await db.query('reset role')
      await db.query(
        "insert into lake.connections values ($1,$2,'servicenow',$3,$4,'vault://fixture/v1',1,1,now()+interval '1 hour')",
        [tenantId, connectionId, domain, containerId],
      )
      await db.query('set local role lake_worker')
      const selection = parts
        .filter((p) => p.mode === 'initial')
        .map(({ partition, fields }) => ({ partition, fields }))
      const sourceId = await registerSource(db, {
        provider: 'servicenow',
        name: 'sandbox',
        containerId,
        permissionDomain: domain,
        connectionId,
        configVersion: '1',
        workspaceId: workspace,
        selection,
      })
      sources.push(sourceId)
      await db.query("update lake.sources set status='active' where source_id=$1", [sourceId])
      await db.query('insert into lake.source_grants values ($1,$2,$3,$4)', [
        tenantId,
        workspace,
        sourceId,
        actorId,
      ])
      const s = { sourceId, epoch: '1' }
      for (const { partition, fields, changes, mode } of parts) {
        const items = changes.map((change) => {
          ensure(change.op === 'upsert' && !change.objectFields.length)
          const binding = {
            ...s,
            tenantId,
            connectionId,
            configVersion: '1',
            accessDomainId: domain,
            complete: true,
          }
          return {
            change: { ...change, binding },
            policy: {
              state: 'verified' as const,
              validUntil: change.access.validUntil,
              readers: { [actorId]: fields },
            },
          }
        })
        const base = await head(db, s),
          op = partition + '/' + mode
        const store = {
          put: async (_: unknown, b: Buffer) => contentDigest(b),
          get: async () => {
            throw Error()
          },
        }
        const rev = await publish(db, s, base, op, items, store)
        ensure((await publish(db, s, base, op, items, store)) === rev)
      }
      await db.query('set local role lake_api')
      ensure(
        (await db.query("select 1 from lake.lexical($1,$2,'incident')", [workspace, sourceId])).rows.length,
      )
    }
    const g = await snapshot(db, workspace)
    ensure(!g.limited && sources.every((s) => g.nodes.some((n) => n.source === s)))
    const byId = new Map(g.nodes.map((n) => [n.id, n.source]))
    ensure(g.edges.every((e) => byId.get(e.from) === byId.get(e.to)))
    const totals = []
    for (const sourceId of sources) {
      const before = g.nodes.filter((n) => n.source === sourceId)
      const rules = before.filter((n) => n.kind === 'business_rule')
      const applies = g.edges.filter((e) => byId.get(e.from) === sourceId && e.relation === 'applies_to')
      ensure(applies.length === rules.length)
      await db.query('reset role')
      await db.query('delete from lake.source_grants where source_id=$1', [sourceId])
      await db.query('set local role lake_api')
      const after = await snapshot(db, workspace)
      ensure(
        !after.nodes.some((n) => n.source === sourceId) &&
          !after.edges.some((e) => byId.get(e.from) === sourceId),
      )
      ensure(
        !(await db.query("select 1 from lake.lexical($1,$2,'incident')", [workspace, sourceId])).rows.length,
      )
      totals.push({ nodes: before.length, appliesTo: applies.length, revoked: true })
    }
    await db.query('rollback')
    await exportGraph?.(g)
    return totals
  } finally {
    await db.close()
  }
}
