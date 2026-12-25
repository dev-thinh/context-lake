// Local maintenance. Use the same source lock, worker role and verified blobs as publication.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import pg from 'pg'
import { inTransaction } from '../src/db/transaction.ts'
import { rebuild } from '../src/graph/rebuild.ts'
import { localStore } from '../src/storage/local.ts'
import { extractor } from '../src/graph/structure.ts'
const [sourceId, revision] = process.argv.slice(2)
const native = process.argv.includes('--native')
const dir = resolve('.itsm/private')
const state = native ? JSON.parse(readFileSync(dir + '/identity.json', 'utf8')) : undefined
if (native && state?.source !== sourceId) throw Error('INVALID_LOCAL_SCOPE')
const database = native ? 'postgres' : process.env.PGDATABASE
if ((!native && !['lake_local', 'lake_test'].includes(database ?? '')) || !sourceId || !revision)
  throw Error('expected local source UUID and revision')
const db = new pg.Client({
  host: native ? resolve('.itsm/pg') : 'postgres', user: 'postgres', database,
  ...(native ? { password: readFileSync(dir + '/key', 'utf8') } : {}),
})
await db.connect()
try {
  const {
    rows: [owner],
  } = await db.query(
    `select tenant_id as "tenantId",principal_id as "actorId" from lake.principals where issuer=$1 and subject=$2 and not locked
       and ($3::uuid is null or (tenant_id=$3 and principal_id=$4))`,
    native ? ['local-itsm', 'dev', state.tenantId, state.actorId] : ['local', 'owner', null, null],
  )
  if (!owner || (native && (!state.tenantId || !state.actorId))) throw Error('INVALID_OWNER')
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
      localStore(native ? dir + '/objects' : '/private'),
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
    if (process.argv.includes('--all')) {
      const { rows: [check] } = await q.query(
        'select count(*)::int as total from lake.graph_versions where source_id=$1 and epoch=$2 and active and extractor=$3',
        [sourceId, epoch, extractor],
      )
      if (check.total !== indexed) throw Error('incomplete_graph_index')
    }
    return { revision, extractor, indexed, ...audit }
  })
  console.log(result)
} finally {
  await db.end()
}
