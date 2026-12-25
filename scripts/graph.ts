import pg from 'pg'
import {loadE5} from '../src/enrichment/e5.ts'
import { authenticate } from '../src/auth/authenticate.ts'
import { resolve } from '../src/auth/principal.ts'
import { trust, ready } from '../src/runtime/config.ts'
import { snapshot } from '../src/graph/visibility.ts'
import { expand, impact, path } from '../src/graph/traverse.ts'
import { rebuild } from '../src/graph/rebuild.ts'
import { publicationStore } from '../src/storage/s3.ts'
import { workerTransaction } from '../src/runtime/dispatch.ts'
import { openRetrieval } from '../src/retrieval/search.ts'
import { configure, plan, runEmbeddings } from '../src/enrichment/index.ts'

const [command, ...args] = process.argv.slice(2)
const env = process.env
async function main() {
  if(command==='enrich'||env.LAKE_QUERY_PROFILE)await loadE5()
  const worker = command === 'rebuild' || command === 'enrich'
  const connectionString = worker ? env.WORKER_DATABASE_URL : env.API_DATABASE_URL
  const root = env.OBJECT_ROOT
  if (!connectionString || !root) throw Error()
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 3000, statement_timeout: 5000 })
  try {
    await ready(pool, root, worker ? 'lake_worker' : 'lake_control')
    if (worker) {
      const [sourceId, epoch, revision] = args
      if (!env.DOCUMENT_ACTOR) throw Error()
      const tx = workerTransaction(pool, JSON.parse(env.DOCUMENT_ACTOR))
      if (command === 'enrich') {
        const s = { sourceId, epoch }
        if (revision === 'off' && args.length === 3) await tx((db) => configure(db, s, null, [], 0))
        else if (revision==='e5-small-int8-v1' && args.length === 5)
          await tx((db) => configure(db, s, revision, args[3].split(','), Number(args[4])))
        else if (args.length !== 2) throw Error()
        const planned = await tx((db) => plan(db, s))
        return { planned, usage: await runEmbeddings(tx, s) }
      }
      if (args.length !== 3) throw Error()
      const indexed = await tx((db) => rebuild(db, { sourceId, epoch }, revision, publicationStore(db, root)))
      return { indexed }
    }
    const { TOKEN, TENANT } = env
    if (!TOKEN || !TENANT) throw Error()
    const identity = authenticate(TOKEN, trust(env))
    const personal = args.at(-1) === '--personal'
    if (personal) args.pop()
    const [workspace, start, end] = args
    const arity = new Map(
      Object.entries({ snapshot: 1, path: 3, expand: 2, impact: 2, search: 2, inspect: 2 }),
    )
    if (!workspace || args.length !== arity.get(command)) throw Error()
    const client = await pool.connect()
    try {
      await client.query('begin read only')
      await client.query('set local role lake_control')
      await resolve(client, identity, TENANT, workspace)
      await client.query("set local lake.developer='strict'")
      if (command === 'search' || command === 'inspect') {
        const profile = env.LAKE_QUERY_PROFILE
        if (profile !== undefined && profile !== 'e5-small-int8-v1') throw Error()
        const reader = await openRetrieval(client, workspace, {
          personal,
          profile,
          graph: env.LAKE_QUERY_GRAPH === '1',
        })
        return await (command === 'search' ? reader.search(start) : reader.inspect(start.split(',')))
      }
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
    'Graph operation failed. Check arguments, role, access, revision and storage. See docs/archive/phases/P4-run.md.',
  )
  process.exitCode = 1
}
