import { collectObject, retireObjects } from '../storage/collect.ts'
import { documents } from '../http/documents.ts'
import { resolve } from '../auth/principal.ts'
import { processFile } from '../documents/upload.ts'
import { workerTransaction } from './dispatch.ts'
import { dispatcher, type Dispatch } from './dispatch.ts'
import pg from 'pg'
import { createServer } from 'node:http'
import { admin } from '../http/admin.ts'
import { authenticate } from '../auth/authenticate.ts'
import { denial } from '../telemetry/audit.ts'
import { ready, trust } from './config.ts'

export function serve(worker: boolean, dispatch?: Dispatch) {
  const role = worker ? 'lake_worker' : 'lake_control'
  const env = process.env
  const connectionString = worker ? env.WORKER_DATABASE_URL : env.API_DATABASE_URL
  const root = env.OBJECT_ROOT
  if (!connectionString || !root) throw Error('missing_config')
  const issuer = trust(env)
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 3000, statement_timeout: 5000 })
  pool.on('error', () => console.error('db_error'))
  const runner = worker && dispatch ? dispatcher(pool, dispatch) : undefined
  const fileActor = worker && (env.DOCUMENT_ACTOR ? JSON.parse(env.DOCUMENT_ACTOR) : dispatch?.actor)
  const fileTx = fileActor ? workerTransaction(pool, fileActor) : undefined
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    res.setHeader('cache-control', 'no-store')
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
    try {
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')
      const tenant = req.headers['x-tenant-id']
      if (!token || typeof tenant !== 'string') throw Error()
      const identity = authenticate(token[1], issuer)
      if (/^\/v1\/(documents|operations)\b/.test(req.url ?? '')) {
        const client = await pool.connect()
        try {
          await client.query('begin')
          await client.query('set local role lake_control')
          await resolve(client, identity, tenant)
          const data = await documents(client, req, root)
          await client.query('commit')
          if ('revision' in data) res.setHeader('etag', '"' + data.revision + '"')
          res.statusCode = req.method === 'GET' ? 200 : 202
          res.end(JSON.stringify(data))
        } catch (e) {
          await client.query('rollback')
          throw e
        } finally {
          client.release()
        }
        return
      }
      let raw = ''
      req.setEncoding('utf8')
      for await (const part of req) {
        raw += part
        if (raw.length > 16384) throw Error()
      }
      const body = JSON.parse(raw || '{}')
      if (!body || Array.isArray(body) || typeof body !== 'object') throw Error()
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query('set local role lake_control')
        const data = await admin(client, identity, tenant, req.method + ' ' + req.url, body)
        await client.query('commit')
        res.end(JSON.stringify(data))
      } catch {
        await client.query('rollback')
        throw Error()
      } finally {
        client.release()
      }
    } catch {
      const event = denial()
      console.warn(JSON.stringify(event))
      res.writeHead(403).end(JSON.stringify(event))
    }
  })
  let collectAt = 0
  let timer: NodeJS.Timeout | undefined
  if (runner || fileTx)
    server.on('listening', () => {
      const poll = async () => {
        try {
          await ready(pool, root, role)
          if (fileTx) await processFile(fileTx, root).catch(() => console.warn('file_tick_failed'))
          await runner?.tick().catch(() => console.warn('sync_tick_failed'))
          if (fileTx && Date.now() >= collectAt) {
            collectAt = Date.now() + 60000
            await fileTx(retireObjects)
            await fileTx((db) => collectObject(db, root))
          }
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
  return server.listen(Number(env.PORT ?? (worker ? 8081 : 8080)), '127.0.0.1')
}
