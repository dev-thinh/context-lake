import pg from 'pg'
import { bootstrap } from '../src/admin/bootstrap.ts'
import { authenticate } from '../src/auth/authenticate.ts'
import { trust } from '../src/runtime/config.ts'

const connectionString = process.env.BOOTSTRAP_DATABASE_URL
if (!connectionString) throw Error('missing_deployment_credential')
const db = new pg.Client({ connectionString })
try {
  let input = ''
  for await (const chunk of process.stdin) input += chunk
  const { token, request } = JSON.parse(input)
  const user = authenticate(token, trust(process.env))
  await db.connect()
  console.log(await bootstrap(db, user, request))
} catch {
  console.error('bootstrap_denied')
  process.exitCode = 1
} finally {
  await db.end()
}
