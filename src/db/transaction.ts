export interface Sql {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>
}
export type Principal = Readonly<{ tenantId: string; actorId: string }>

// A checked-out connection, never pool.query. Caller releases after settlement.
export async function inTransaction<T>(db: Sql, actor: Principal, work: (db: Sql) => Promise<T>) {
  await db.query('BEGIN')
  try {
    await setPrincipal(db, actor)
    const value = await work(db)
    await db.query('COMMIT')
    return value
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

export async function setPrincipal(db: Sql, { tenantId, actorId }: Principal) {
  if (!actorId || !tenantId) throw new Error('missing_principal')
  await db.query(
    "select set_config('lake.tenant_id',$1::uuid::text,true), set_config('lake.actor_id',$2::uuid::text,true)",
    [tenantId, actorId],
  )
}
