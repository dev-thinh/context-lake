import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { database } from '../fixtures/payments.ts'
import { admit } from '../../src/documents/upload.ts'
import { reserve, settle } from '../../src/usage/ledger.ts'
import { inTransaction, type Sql } from '../../src/db/transaction.ts'

database()
it.runIf(process.env.TEST_DATABASE_URL)(
  'G7.2 serializes two token requests and 50 competing uploads on real connections',
  async () => {
    const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 50 })
    const tenantId = randomUUID(),
      actorId = randomUUID()
    const root = await mkdtemp(join(tmpdir(), 'lake-race-'))
    const run = async <T>(fn: (db: Sql) => Promise<T>) => {
      const client = await pool.connect()
      try {
        return await inTransaction(client, { tenantId, actorId }, async (db) => {
          await db.query('set local role lake_control')
          return fn(db)
        })
      } finally {
        client.release()
      }
    }
    try {
      await pool.query('insert into lake.tenants(tenant_id) values($1)', [tenantId])
      await pool.query("insert into lake.principals values($1,$2,'test','owner')", [tenantId, actorId])
      await pool.query(
        `insert into lake.quotas(tenant_id,scope_type,scope_id,period,unit,ceiling) values
      ($1,'tenant',$1,'day','tokens',10000),($1,'tenant',$1,'day','upload_bytes',500)`,
        [tenantId],
      )
      const provider: number[] = []
      const charge = (key: string, amount: number, actual: number) =>
        run(async (db) => {
          if (await reserve(db, { actor: actorId, unit: 'tokens', amount, key, input: key })) {
            provider.push(actual)
            await settle(db, key, actual)
          }
        })
      await charge('old', 8500, 8500)
      const pair = await Promise.allSettled([charge('a', 1000, 900), charge('b', 1000, 900)])
      expect(pair.filter((p) => p.status === 'fulfilled')).toHaveLength(1)
      const winning = pair[0].status === 'fulfilled' ? 'a' : 'b'
      await charge(winning, 1000, 900)
      const received: number[] = []
      const requests = await Promise.allSettled(
        Array.from({ length: 50 }, (_, i) =>
          run((db) =>
            admit(db, root, { key: String(i), size: 100 }, async () => {
              const bytes = Buffer.alloc(100, 97)
              received.push(bytes.length)
              return { title: 'test', name: 'test.txt', bytes }
            }),
          ),
        ),
      )
      const rejected = requests.filter((r) => r.status === 'rejected')
      expect(rejected).toHaveLength(45)
      expect(rejected.every((r) => r.reason.message === 'QUOTA_EXCEEDED')).toBe(true)
      const ledger = await run(
        async (db) =>
          (
            await db.query(`select unit,used::int,reserved::int,available::int from lake.balances
      where scope_type='tenant' order by unit`)
          ).rows,
      )
      expect(provider).toEqual([8500, 900])
      expect(received).toHaveLength(5)
      expect(ledger).toEqual([
        { unit: 'tokens', used: 9400, reserved: 0, available: 600 },
        { unit: 'upload_bytes', used: 500, reserved: 0, available: 0 },
      ])
      await mkdir('artifacts/p7', { recursive: true })
      await writeFile(
        'artifacts/p7/reconciliation.json',
        JSON.stringify({ provider, received, rejected: rejected.length, ledger }, null, 2),
      )
    } finally {
      await pool.end()
      await rm(root, { recursive: true, force: true })
    }
  },
  60000,
)
