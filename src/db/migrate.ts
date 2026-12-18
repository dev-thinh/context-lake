import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import type { Sql } from './transaction.ts'

export interface MigrationClient extends Sql {
  exec(sql: string): Promise<unknown>
}
export async function migrate(db: MigrationClient) {
  const dir = new URL('../../db/migrations/', import.meta.url)
  const names = (await readdir(dir)).filter((n) => /^\d{3}_\w+\.sql$/.test(n)).sort()
  if (!names.length) throw new Error('missing_migrations')
  await db.query('BEGIN')
  try {
    await db.query('select pg_advisory_xact_lock(912176)')
    await db.query(
      'create table if not exists public.lake_migrations(version text primary key, checksum text not null)',
    )
    const applied = (
      await db.query<{ version: string; checksum: string }>(
        'select * from public.lake_migrations order by version',
      )
    ).rows
    if (applied.length > names.length) throw new Error('unknown_migration')
    for (const [i, name] of names.entries()) {
      const sql = (await readFile(new URL(name, dir), 'utf8')).replace(/\r\n/g, '\n')
      const hash = createHash('sha256').update(sql).digest('hex')
      if (applied[i]) {
        if (applied[i].version !== name || applied[i].checksum !== hash) throw new Error('migration_drift')
        continue
      }
      await db.exec(sql)
      await db.query('insert into public.lake_migrations values ($1,$2)', [name, hash])
    }
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}
