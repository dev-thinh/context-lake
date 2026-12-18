import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import pg from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import { vector } from '@electric-sql/pglite/vector'
import { migrate, type MigrationClient } from '../../src/db/migrate.ts'
import { setPrincipal, type Sql } from '../../src/db/transaction.js'

export function database() {
  let db: MigrationClient
  let close: () => Promise<void>
  beforeAll(async () => {
    if (process.env.TEST_DATABASE_URL) {
      const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL })
      await client.connect()
      db = { query: client.query.bind(client), exec: (sql) => client.query(sql) }
      close = () => client.end()
    } else {
      const engine = new PGlite({ extensions: { btree_gist, vector } })
      db = engine
      close = () => engine.close()
    }
    await migrate(db)
  })
  beforeEach(async () => {
    await db.query('begin')
  })
  afterEach(async () => {
    await db.query('rollback')
  })
  afterAll(async () => {
    await close?.()
  })
  return () => db
}

const names = [
  't1',
  't2',
  'a',
  'b',
  'c',
  'd',
  'payments',
  'support',
  'domain',
  'domain2',
  'cn',
  'cn2',
  'cn3',
] as const
export const ids = Object.fromEntries(
  names.map((name, index) => [name, '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0')]),
) as Record<(typeof names)[number], string>

export const external = {
  name: 'DEV',
  provider: 'servicenow',
  containerId: 'DEV',
  permissionDomain: ids.domain,
  connectionId: ids.cn,
  configVersion: '1',
  workspaceId: ids.payments,
  selection: [{ partition: 'incident', fields: ['title', 'script'] }],
}
export const local = {
  name: 'DEV',
  provider: 'file',
  containerId: 'library-01',
  permissionDomain: ids.domain,
  workspaceId: ids.payments,
  selection: [{ partition: 'document', fields: ['title', 'body'] }],
}

export async function scope(
  db: Sql,
  tenantId = ids.t1,
  actorId = ids.a,
  role: 'lake_api' | 'lake_worker' = 'lake_worker',
) {
  await db.query('set local role ' + role)
  await setPrincipal(db, { tenantId, actorId })
}

export async function connection(db: Sql, id: string, domain = ids.domain, container = 'DEV') {
  await db.query('reset role')
  await db.query(
    `insert into lake.connections values ($1,$2,'servicenow',$3,$4,'vault://fixture/v1',1,1,now()+interval '1 day')`,
    [ids.t1, id, domain, container],
  )
  await scope(db)
}

export async function seed(db: Sql) {
  for (const [tenant, actor, workspace] of [
    [ids.t1, ids.a, ids.payments],
    [ids.t1, ids.b, ids.payments],
    [ids.t1, ids.c, ids.support],
    [ids.t2, ids.d, ids.payments],
  ]) {
    await db.query('insert into lake.tenants values ($1) on conflict do nothing', [tenant])
    await db.query("insert into lake.principals values ($1,$2,'fixture',$3)", [tenant, actor, actor])
    await db.query('insert into lake.workspaces values ($1,$2) on conflict do nothing', [tenant, workspace])
    await db.query('insert into lake.memberships values ($1,$2,$3)', [tenant, workspace, actor])
  }
  await connection(db, ids.cn)
}
