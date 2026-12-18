import { expect, it } from 'vitest'
import { registerSource } from '../../src/sources/registry.js'
import { database, ids, scope, seed, local } from '../fixtures/payments.js'
import { migrate } from '../../src/db/migrate.ts'
import { inTransaction } from '../../src/db/transaction.js'

const db = database()
it('migrates twice with stable checksums and protects all tenant keys', async () => {
  const q = db()
  await q.query('rollback')
  await migrate(q)
  await q.query('begin')
  const result = await q.query(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='lake' and c.relkind='r' and
    (not c.relrowsecurity or not c.relforcerowsecurity or not exists
      (select from pg_policy where polrelid=c.oid and polqual is not null and polwithcheck is not null)
     or exists (select from pg_constraint k where k.conrelid=c.oid and k.contype in ('p','u','f')
       and (pg_get_constraintdef(k.oid) not like '%(tenant_id%' or
          (k.contype='f' and pg_get_constraintdef(k.oid) not like '%REFERENCES %(tenant_id%'))))`)
  expect(result.rows).toEqual([])
  expect((await q.query('select * from public.lake_migrations')).rows.length).toBeGreaterThanOrEqual(3)
})
it('isolates actors across commit and rollback on the same session', async () => {
  const q = db()
  await q.query('rollback')
  for (const fail of [false, true]) {
    const run = inTransaction(q, { tenantId: ids.t1, actorId: ids.a }, async (client) => {
      expect((await client.query("select current_setting('lake.tenant_id') as t")).rows[0].t).toBe(ids.t1)
      if (fail) throw new Error('rollback')
    })
    if (fail) await expect(run).rejects.toThrow('rollback')
    else await run
    expect(
      (await q.query("select nullif(current_setting('lake.actor_id',true),'') as a")).rows[0].a,
    ).toBeNull()
  }
  await q.query('begin')
})
it('blocks wrong tenant writes and cross-tenant references as a non-owner', async () => {
  const q = db()
  await seed(q)
  await scope(q, ids.t2, ids.d)
  expect((await q.query('select * from lake.connections')).rows).toEqual([])
  await expect(
    q.query('insert into lake.source_epochs values ($1,$2,1)', [ids.t1, ids.support]),
  ).rejects.toMatchObject({ code: '42501' })
})
it('rejects a foreign workspace even with matching object identifiers', async () => {
  const q = db()
  await seed(q)
  await scope(q, ids.t2, ids.d)
  const source = await registerSource(q, local)
  await expect(
    q.query('insert into lake.workspace_sources values ($1,$2,$3)', [ids.t2, ids.support, source]),
  ).rejects.toMatchObject({ code: '23503' })
})
it('requires actor even when tenant is set', async () => {
  const q = db()
  await seed(q)
  await q.query("select set_config('lake.actor_id','',true)")
  expect((await q.query('select * from lake.connections')).rows).toEqual([])
})
it('reuses one session for T1, T2 and missing context without updating foreign rows', async () => {
  const q = db()
  await seed(q)
  await scope(q)
  expect((await q.query('select from lake.connections')).rows).toHaveLength(1)
  await scope(q, ids.t2, ids.d)
  expect(
    (
      await q.query('update lake.tenants set authz_version=2 where tenant_id=$1 returning tenant_id', [
        ids.t1,
      ])
    ).rows,
  ).toEqual([])
  await q.query("select set_config('lake.tenant_id','',true)")
  expect((await q.query('select from lake.tenants')).rows).toEqual([])
  await scope(q)
  expect((await q.query('select authz_version::text as v from lake.tenants')).rows).toEqual([{ v: '1' }])
  await scope(q, ids.t1, ids.a, 'lake_api')
  await expect(q.query('select from lake.connections')).rejects.toMatchObject({ code: '42501' })
})
