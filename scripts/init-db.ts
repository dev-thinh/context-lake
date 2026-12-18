import pg from 'pg'
import { migrate } from '../src/db/migrate.ts'

const connectionString = process.env.DATABASE_MIGRATION_URL
if (!connectionString) throw new Error('missing_migration_url')
const client = new pg.Client({ connectionString })
try {
  await client.connect()
  await migrate({ query: client.query.bind(client), exec: (sql) => client.query(sql) })
  console.log('Schema verified')
} catch {
  console.error('Database initialization failed')
  process.exitCode = 1
} finally {
  await client.end()
}
