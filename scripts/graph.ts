import pg from 'pg'
import { authenticate } from '../src/auth/authenticate.ts'
import { resolve } from '../src/auth/principal.ts'
import { trust, ready } from '../src/runtime/config.ts'
import { snapshot } from '../src/graph/visibility.ts'
import { expand, impact, path } from '../src/graph/traverse.ts'
import { rebuild } from '../src/graph/rebuild.ts'
import { publicationStore } from '../src/storage/s3.ts'
import { workerTransaction } from '../src/runtime/dispatch.ts'

const [command, ...args] = process.argv.slice(2)
const env = process.env
async function main() {
  const worker = command === 'rebuild'
  const connectionString = worker ? env.WORKER_DATABASE_URL : env.API_DATABASE_URL
  const root = env.OBJECT_ROOT
  if (!connectionString || !root) throw Error()
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 3000, statement_timeout: 5000 })
  try {
    await ready(pool, root, worker ? 'lake_worker' : 'lake_control')
    if (worker) {
      const [sourceId, epoch, revision] = args
      if (args.length !== 3 || !env.DOCUMENT_ACTOR) throw Error()
      const tx = workerTransaction(pool, JSON.parse(env.DOCUMENT_ACTOR))
      const indexed = await tx((db) => rebuild(db, { sourceId, epoch }, revision, publicationStore(db, root)))
      return { indexed }
    }
    const { TOKEN, TENANT } = env
    if (!TOKEN || !TENANT) throw Error()
    const identity = authenticate(TOKEN, trust(env))
    const personal = args.at(-1) === '--personal'
    if (personal) args.pop()
    const [workspace, start, end] = args
    if (
      !workspace ||
      !Object.hasOwn({ snapshot: 1, path: 3, expand: 2, impact: 2 }, command) ||
      args.length !== (command === 'snapshot' ? 1 : command === 'path' ? 3 : 2)
    )
      throw Error()
    const client = await pool.connect()
    try {
      await client.query('begin read only')
      await client.query('set local role lake_control')
      await resolve(client, identity, TENANT, workspace)
      const g = await snapshot(client, workspace, personal && command !== 'impact')
      switch (command) {
        case 'snapshot':
          return g
        case 'path':
          return path(g, start, end, { personal })
        case 'expand':
          return expand(g, start, { personal })
        case 'impact':
          return impact(g, start)
      }
    } finally {
      try {
        await client.query('rollback')
      } finally {
        client.release()
      }
    }
  } finally {
    await pool.end()
  }
}
try {
  console.log(JSON.stringify(await main(), null, 2))
} catch {
  console.error(
    'Graph operation failed. Check arguments, role, access, revision and storage. See docs/phases/P4-run.md.',
  )
  process.exitCode = 1
}
