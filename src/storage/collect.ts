import { removeRemote } from './s3.ts'
import type { Sql } from '../db/transaction.ts'
import { join } from 'node:path'
import { unlink } from 'node:fs/promises'
import { localStore, privateStore } from './local.ts'

// Run each step in its own committed worker transaction. A hold wins until actual collection.
export async function retireObjects(db: Sql) {
  // The restrictive cleanup policy applies the same hold and deadline as field_objects.
  await db.query('delete from lake.chunks where source_id in (select source_id from lake.documents where deleted)')
  return (
    await db.query(`with removed as (
 delete from lake.field_objects f using lake.documents d,lake.sources s
 where f.source_id=d.source_id and d.source_id=s.source_id and s.provider='file'
 and d.deleted and s.status='retired' and not d.held and d.purge_after<=clock_timestamp()
 returning f.tenant_id,f.source_id,f.epoch,f.digest)
 insert into lake.object_gc(tenant_id,source_id,epoch,digest) select distinct * from removed
 on conflict do nothing returning source_id`)
  ).rows.length
}

export async function collectObject(db: Sql, root: string) {
  const row = (
    await db.query<{
      tenant: string
      source: string
      epoch: string
      digest: string
    }>(`select g.tenant_id as tenant,g.source_id as source,g.epoch,encode(g.digest,'hex') as digest
 from lake.object_gc g join lake.documents d using(tenant_id,source_id) join lake.sources s using(tenant_id,source_id)
 where g.ready_at<=clock_timestamp() and d.deleted and not d.held and d.purge_after<=clock_timestamp()
 and s.status='retired' and s.provider='file' and not exists(select from lake.field_objects f
 where f.source_id=g.source_id and f.epoch=g.epoch and f.digest=g.digest)
 order by g.ready_at limit 1 for update of g,d,s skip locked`)
  ).rows[0]
  if (!row) return false
  const scope = { ...row, epoch: String(row.epoch) }
  await privateStore(root)
  if (!(await removeRemote(db, scope, row.digest)))
    try {
      await localStore(root).get(scope, row.digest)
      await unlink(join(root, [scope.tenant, scope.source, scope.epoch, row.digest].join('-')))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  await db.query("delete from lake.object_gc where source_id=$1 and epoch=$2 and digest=decode($3,'hex')", [
    row.source,
    row.epoch,
    row.digest,
  ])
  return true
}
