import pg from 'pg'
import { readFile } from 'node:fs/promises'
import { inTransaction } from '../src/db/transaction.ts'
import { acceptDecision, type Decision } from '../src/connectors/servicenow/decisions.ts'

const connectionString = process.env.DATABASE_MIGRATION_URL
if (!connectionString || process.argv.length !== 3)
  throw Error('expected_management_database_and_decision_file')
const client = new pg.Client({ connectionString })
try {
  const decision: Decision = JSON.parse(await readFile(process.argv[2], 'utf8'))
  await client.connect()
  await inTransaction(client, { tenantId: decision.tenant_id, actorId: decision.actor_id }, (db) =>
    acceptDecision(db, decision),
  )
  console.log('Applied source access decision')
} catch {
  console.error('Unable to apply source access decision')
  process.exitCode = 1
} finally {
  await client.end()
}
