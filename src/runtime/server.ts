import { collectObject, retireObjects } from '../storage/collect.ts'
import { v1 } from '../http/v1.ts'
import { web } from '../http/web.ts'
import { processFile } from '../documents/upload.ts'
import { processShare } from '../documents/review.ts'
import { fairQueue } from '../jobs/fairness.ts'
import { workerTransaction } from './dispatch.ts'
import { dispatcher, type Dispatch } from './dispatch.ts'
import pg from 'pg'
import { createServer } from 'node:http'
import { ready, trust } from './config.ts'

export function serve(
  worker: boolean,
  dispatch?: Dispatch,
  local?: import('../connectors/servicenow/local.ts').LocalSnow,
) {
  const role = worker ? 'lake_worker' : 'lake_control'
  const env = process.env
  const connectionString = worker ? env.WORKER_DATABASE_URL : env.API_DATABASE_URL
  const root = env.OBJECT_ROOT
  if (!connectionString || !root) throw Error('missing_config')
  const issuer = trust(env)
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 3000,
    statement_timeout: local || env.PGDATABASE === 'lake_local' ? 30000 : 5000,
  })
  pool.on('error', () => console.error('db_error'))
  const runner = worker && dispatch ? dispatcher(pool, dispatch) : undefined
  const fileActor = worker && (env.DOCUMENT_ACTOR ? JSON.parse(env.DOCUMENT_ACTOR) : dispatch?.actor)
  const actors: import('../db/transaction.ts').Principal[] =
    worker && env.DOCUMENT_ACTORS ? JSON.parse(env.DOCUMENT_ACTORS) : fileActor ? [fileActor] : []
  const workers = actors.map((actor) => ({ tenant: actor.tenantId, tx: workerTransaction(pool, actor) }))
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    if (
      req.headers.origin &&
      !['http://' + req.headers.host, 'https://' + req.headers.host].includes(req.headers.origin)
    ) {
      res.writeHead(403).end('{}')
      return
    }
    if (!worker && (await web(req, res))) return
    if (req.url === '/live') return void res.end('{}')
    try {
      await ready(pool, root, role)
      if (req.url === '/ready') return void res.end('{}')
    } catch {
      res.writeHead(503).end('{}')
      return
    }
    const hook =
      runner && req.method === 'POST' && /^\/connections\/([a-f0-9-]{36})\/events$/.exec(req.url ?? '')
    if (runner && hook) {
      try {
        const chunks: Buffer[] = []
        let length = 0
        for await (const chunk of req) {
          length += chunk.length
          if (length > 8192) throw Error()
          chunks.push(chunk)
        }
        const signature = req.headers['x-signature']
        if (typeof signature !== 'string') throw Error()
        await runner.event(hook[1], Buffer.concat(chunks), Number(req.headers['x-timestamp']), signature)
        res.writeHead(202).end('{}')
      } catch {
        res.writeHead(403).end('{}')
      }
      return
    }
    if (worker) {
      res.writeHead(404).end('{}')
      return
    }
    if (req.url?.startsWith('/v1/') || req.url === '/mcp') return v1(req, res, pool, issuer, root, local)
    res.writeHead(404).end('{}')
  })
  let collectAt = 0
  let timer: NodeJS.Timeout | undefined
  if (runner || workers.length)
    server.on('listening', () => {
      const poll = async () => {
        try {
          await ready(pool, root, role)
          const round = fairQueue()
          const collect = Date.now() >= collectAt
          if (collect) collectAt = Date.now() + 60000
          for (const { tenant, tx } of workers) {
            round.add('control', tenant, () => processFile(tx, root, true))
            round.add('publish', tenant, () => processShare(tx, root))
            round.add('personal', tenant, () => processFile(tx, root, false))
            if (collect)
              round.add('optional', tenant, async () => {
                await tx((db) =>
                  db.query('delete from lake.session_files where expires_at<=clock_timestamp()'),
                )
                await tx(retireObjects)
                await tx((db) => collectObject(db, root))
              })
          }
          const drain = async () => {
            while (round.pending) await round.next().catch(() => console.warn('document_tick_failed'))
          }
          await Promise.all([drain(), runner?.tick().catch(() => console.warn('sync_tick_failed'))])
        } catch {
          console.warn('worker_tick_failed')
        }
        if (server.listening) timer = setTimeout(poll, 1000)
      }
      void poll()
    })
  server.on('close', () => {
    clearTimeout(timer)
    void pool.end()
  })
  return server.listen(
    Number(env.PORT ?? (worker ? 8081 : 8080)),
    worker ? '127.0.0.1' : (env.LAKE_BIND_HOST ?? '127.0.0.1'),
  )
}
