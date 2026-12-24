import type pg from 'pg'
import { inTransaction, type Principal } from '../db/transaction.ts'
import { probeNext } from '../connections/discover.ts'
import { runNext, type Transaction, type Worker } from '../sync/scan.ts'
import { webhook } from '../sync/inbox.ts'

export type Dispatch = {
  actor: Principal
  environment: Worker
  eventKey: (connection: string) => Buffer
  scheduled?: boolean
  limits?: import('../sync/lease.ts').Limits
}
export function workerTransaction(pool: pg.Pool, actor: Principal) {
  const tx: Transaction = async (fn) => {
    const client = await pool.connect()
    try {
      return await inTransaction(client, actor, async (db) => {
        await db.query('set local role lake_worker')
        if(process.env.PGDATABASE!=='lake_test') await db.query("set local lake.developer='strict'")
        return fn(db)
      })
    } finally {
      client.release()
    }
  }
  return tx
}
export function dispatcher(pool: pg.Pool, d: Dispatch) {
  const tx = workerTransaction(pool, d.actor)
  return {
    async tick() {
      await tx((db) => probeNext(db, d.environment))
      return runNext(tx, d.environment, d.limits, d.scheduled)
    },
    event(connection: string, raw: Buffer, time: number, signature: string) {
      return tx((db) =>
        webhook(db, connection, raw, time, signature, d.environment.clock.now(), d.eventKey(connection)),
      )
    },
  }
}
