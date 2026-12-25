// Local maintenance. Use the same source lock, worker role and verified blobs as publication.
import pg from 'pg'
import { inTransaction } from '../src/db/transaction.ts'
import { rebuild } from '../src/graph/rebuild.ts'
import { localStore } from '../src/storage/local.ts'
import { extractor } from '../src/graph/structure.ts'
const [sourceId, revision] = process.argv.slice(2)
const database = process.env.PGDATABASE
if (!['lake_local', 'lake_test'].includes(database ?? '') || !sourceId || !revision)
  throw Error('expected local source UUID and revision')
const db = new pg.Client({ host: 'postgres', user: 'postgres', database })
await db.connect()
try {
  const {
    rows: [owner],
  } = await db.query(
    `select tenant_id as "tenantId",principal_id as "actorId" from lake.principals where issuer='local' and subject='owner'`,
  )
  const result = await inTransaction(db, owner, async (q) => {
    await q.query('set local role lake_worker')
    await q.query("set local lock_timeout='90s'")
    const {
      rows: [head],
    } = await q.query('select epoch from lake.heads where source_id=$1 and revision=$2', [sourceId, revision])
    if (!head) throw Error('stale_revision')
    const epoch = String(head.epoch)
    const indexed = await rebuild(
      q,
      { sourceId, epoch },
      revision,
      localStore('/private'),
      undefined,
      process.argv.includes('--all') ? 'graph' : 'business_rule',
      process.argv.includes('--force'),
    )
    const {
      rows: [audit],
    } = await q.query(
      `select count(distinct g.resource_id)::int as rules,
      count(distinct g.resource_id) filter(where f.locator like '%#filter_condition@%')::int as filtered,
      count(*) filter(where f.relation='reads')::int as reads,
      count(*) filter(where f.relation='writes')::int as writes,
      count(*) filter(where f.term='encoded' and f.namespace='diagnostic')::int as incomplete
      from lake.graph_versions g join lake.resources r using(tenant_id,source_id,epoch,resource_id)
      left join lake.graph_refs f using(tenant_id,source_id,epoch,resource_id,version_id)
      where source_id=$1 and epoch=$2 and r.kind='business_rule' and g.active and g.extractor=$3`,
      [sourceId, epoch, extractor],
    )
    if (!indexed || (!process.argv.includes('--all') && audit.rules !== indexed))
      throw Error('incomplete_rule_index')
    return { revision, extractor, indexed, ...audit }
  })
  console.log(result)
} finally {
  await db.end()
}
