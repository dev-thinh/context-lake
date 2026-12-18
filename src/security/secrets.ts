import type { Sql } from '../db/transaction.ts'
// Bind the resolver to the trusted dispatch record, never to connector input.
export function secretForJob(
  db: Sql,
  job: Readonly<{ source: string; connection: string; version: string }>,
  vault: (ref: string) => Promise<string>,
) {
  const { source, connection, version } = job
  return async (requested: string) => {
    try {
      if (requested !== connection) throw Error()
      const {
        rows: [row],
      } = await db.query<{ secret_ref: string }>(
        `select secret_ref from lake.connections c
        join lake.source_connections sc using(tenant_id,connection_id)
        join lake.sources s using(tenant_id,source_id)
        where source_id=$1 and connection_id=$2 and c.config_version=$3 and s.status='active'
        and c.verified_version=c.config_version and c.verified_until>clock_timestamp()`,
        [source, connection, version],
      )
      if (!row?.secret_ref.startsWith('vault://')) throw Error()
      const secret = await vault(row.secret_ref)
      if (!secret) throw Error()
      return secret
    } catch {
      throw Error('secret_unavailable')
    }
  }
}
