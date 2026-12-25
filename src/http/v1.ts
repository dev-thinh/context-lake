import type { IncomingMessage, ServerResponse } from 'node:http'
import type pg from 'pg'
import { authenticate, type Trust } from '../auth/authenticate.ts'
import { setPrincipal } from '../db/transaction.ts'
import { randomUUID, createHash } from 'node:crypto'
import { resolve } from '../auth/principal.ts'
import { RefreshRequired } from '../context/freshness.ts'
import { loadSnapshot } from '../context/resolve.ts'
import { query } from '../retrieval/service.ts'
import { personal } from '../personal/views.ts'
import { semanticEnabled } from '../enrichment/e5.ts'
import { management } from './management.ts'
import { context } from './manageCommon.ts'
import { usage } from './usage.ts'
import { settings } from '../personal/settings.ts'
import { review } from '../documents/review.ts'
import { accept } from '../admin/memberships.ts'
import { createAccess } from './manageAccess.ts'
import { documents } from './documents.ts'
import { rpc } from '../mcp/tools.ts'
import { once, type Reply } from './idempotency.ts'
import { contract, validateRequest, validateResponse } from './validate.ts'
import { publicError } from './errors.ts'
import { localAnswer } from './localAnswer.ts'
import { verifyPassages } from '../context/evidence.ts'

type Body = Record<string, unknown>
async function readBody(req: IncomingMessage): Promise<Body> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const part of req) {
    if ((size += part.length) > 256 * 1024) throw Error('INPUT_TOO_LARGE')
    chunks.push(part)
  }
  if (!size) return {}
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw Error('UNSUPPORTED_MEDIA')
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!data || Array.isArray(data) || typeof data !== 'object') throw Error('INVALID_REQUEST')
  return data
}
const queries = new Set([
  '/evidence',
  '/contexts/resolve',
  '/contexts/compose',
  '/overview',
  '/search',
  '/inspect',
  '/graph/expand',
  '/graph/rules',
  '/graph/analyze',
  '/graph/path',
  '/impact',
  '/developer-context',
])
export async function v1(
  req: IncomingMessage,
  res: ServerResponse,
  pool: pg.Pool,
  trust: Trust,
  root: string,
  local?: import('../connectors/servicenow/local.ts').LocalSnow,
) {
  const mcp = req.url === '/mcp'
  let body: Body = {}
  try {
    const method = req.method!
    if (mcp && method !== 'POST') return void res.writeHead(405, { Allow: 'POST' }).end()
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')
    const tenant = req.headers['x-tenant-id']
    if (!token || typeof tenant !== 'string') throw Error('UNAUTHENTICATED')
    const identity = authenticate(token[1], trust)
    const url = new URL(req.url!, 'http://localhost')
    const path = url.pathname.slice(3)
    const file = /^\/documents(?:\/[\w-]+(?:\/search)?)?$/.test(path)
    const legacy = file && path.endsWith('/search') && method === 'GET'
    const op = mcp || legacy ? null : contract(method, path)
    if (!file || method === 'GET' || method === 'DELETE') body = await readBody(req)
    if (op) validateRequest(op, body, req.headers, url.searchParams)
    let activate: (() => void) | undefined
    const client = await pool.connect()
    try {
      await client.query(mcp || queries.has(path) || path === '/local/answer' ? 'begin isolation level repeatable read' : 'begin')
      await client.query('set local role lake_control')
      const invitation = /^\/invitations\/[^/]+\/accept$/.test(path) && method === 'POST'
      // Write paths keep the original membership, action and owner checks.
      const sharedRead = mcp || queries.has(path) || path === '/local/answer' ||
        (method === 'GET' && (['/session', '/sources', '/workspaces', '/grants', '/preferences', '/documents'].includes(path)
          || /^\/sources\/[a-f0-9-]+$/.test(path)))
      if (sharedRead) await client.query("set local lake.shared_read='on'")
      const actor = invitation ? null : await resolve(client, identity, tenant)
      // The local E2E launcher uses an offline connector in its disposable database.
      const strict = !(local && process.env.PGDATABASE === 'lake_test')
      if (strict) await client.query("set local lake.developer='strict'")
      if (path.startsWith('/session-files') || path === '/contexts/compose') {
        await client.query("select set_config('lake.session_key',$1,true)", [
          createHash('sha256').update(token[1]).digest('hex'),
        ])
        await client.query("select set_config('lake.session_expiry',$1,true)", [String(identity.expires)])
      }
      let recheck: string | undefined
      const call = async (route: string, input: Body) => {
        if (!actor) throw Error('FORBIDDEN')
        if (route === '/overview' && input.context) {
          const pin = (await query(client, actor, '/contexts/resolve', input.context as Body)) as {
            snapshot_id: string
          }
          const { context, ...rest } = input
          input = { ...rest, snapshot_id: pin.snapshot_id }
        }
        const result = await query(client, actor, route, input)
        recheck = String(input.snapshot_id ?? (result as Body).snapshot_id)
        return result
      }
      const route = async (): Promise<Reply> => {
        if (mcp) return { data: await rpc(body, call) }
        if (invitation) {
          await setPrincipal(client, { tenantId: tenant, actorId: randomUUID() })
          const member = (
            await client.query(
              "select principal_id from lake.principals where issuer=$1 and subject=$2 and not locked and kind='user'",
              [identity.issuer, identity.subject],
            )
          ).rows[0]
          if (!member) throw Error('FORBIDDEN')
          await setPrincipal(client, { tenantId: tenant, actorId: member.principal_id })
          return once(
            client,
            method + ' ' + path,
            req.headers['idempotency-key'] as string,
            body,
            async () => {
              await accept(client, tenant, path.split('/')[2], identity)
              return { data: { operation_id: path.split('/')[2] } }
            },
          )
        }
        if (!actor) throw Error('FORBIDDEN')
        const managed =
          local &&
          actor.admin &&
          actor.actorId === local.owner.actorId &&
          actor.tenantId === local.owner.tenantId
            ? local
            : undefined
        if (path.startsWith('/local/pdi/')) {
          if (!managed?.personal) throw Error('FORBIDDEN')
          const source = path.split('/')[3]
          if (method === 'GET') return { data: await managed.personal(source, identity.expires * 1000) }
          await client.query('commit')
          try {
            return { data: await managed.personal(source, identity.expires * 1000,
              body as Parameters<typeof managed.personal>[2]) }
          } finally {
            delete body.secret
            await client.query('begin')
          }
        }
        if (path === '/local/answer') {
          if (!managed || !['ollama', 'llama'].includes(process.env.LAKE_CHAT ?? ''))
            throw Error('UNSUPPORTED_CAPABILITY')
          recheck = String(body.snapshot_id)
          const pin = await loadSnapshot(client, actor, recheck)
          verifyPassages(pin, body as Parameters<typeof verifyPassages>[1])
          return { data: null }
        }
        if (path.startsWith('/local/servicenow')) {
          if (!managed) throw Error('FORBIDDEN')
          if (method === 'GET') return { data: { ...managed.catalog(), stats: await managed.stats() } }
          const match = req.headers['if-match']
          return once(
            client,
            method + ' ' + path,
            req.headers['idempotency-key'] as string,
            [managed.fingerprint(body), match],
            async () => {
              const saved = await managed.save(
                client,
                body as Parameters<typeof managed.save>[1],
                path.split('/')[3],
                match,
              )
              activate = saved.activate
              return saved.reply
            },
          )
        }
        if (queries.has(path)) return { data: await call(path, body) }
        if (path === '/session') {
          const row = (
            await client.query(
              `select authz_version,coalesce(display_name,subject) display_name from lake.tenants
       join lake.principals using(tenant_id) where principal_id=$1`,
              [actor.actorId],
            )
          ).rows[0]
          return {
            data: {
              ...row,
              admin: actor.admin,
              actor_id: actor.actorId,
              tenant_id: tenant,
              expires_at: new Date(identity.expires * 1000).toISOString(),
            },
          }
        }
        const upload =
          method === 'GET' &&
          /^\/operations\/[\w-]+$/.test(path) &&
          (await client.query('select from lake.uploads where operation_id=$1', [path.split('/')[2]])).rows
            .length
        if (file || upload) {
          const data = await documents(client, req, root)
          return { data, etag: 'version' in data ? String(data.version) : undefined }
        }
        const privateRoute = /^\/(views|annotations)\b/.test(path)
        const mutate = async (): Promise<Reply> => {
          if (privateRoute) return personal(client, actor, method, path + url.search, body, req.headers)
          const ctx = context(client, actor, method, path + url.search, body, req.headers)
          if (['quotas', 'usage'].includes(ctx.group)) return usage(ctx)
          if (['collections', 'preferences', 'session-files'].includes(ctx.group)) return settings(ctx)
          if (ctx.group === 'submissions' || (ctx.group === 'documents' && ctx.action !== 'versions'))
            return review(ctx, root)
          if (ctx.group === 'operations' && method === 'GET' && ctx.id) {
            const op = (
              await client.query(
                "select submission_id operation_id,case state when 'published' then 'succeeded' when 'rejected' then 'succeeded' when 'stale' then 'cancelled' else state end state,'review' stage from lake.submissions where submission_id=$1 and state<>'pending'",
                [ctx.id],
              )
            ).rows[0]
            if (op) return { data: op }
          }
          const target = path.split('/')[2]
          if (path === '/connections/' + target && local?.instances.has(target)) {
            if (method === 'PATCH') throw Error('UNSUPPORTED_CAPABILITY')
            if (method === 'DELETE') {
              if (!managed) throw Error('FORBIDDEN')
              await client.query('delete from lake.local_connections where connection_id=$1', [target])
              activate = () => managed.forget(target)
            }
          }
          const result = await management(client, actor, method, path + url.search, body, req.headers)
          if (path === '/connectors' && managed) {
            return {
              data: {
                items: [
                  {
                    provider: 'servicenow',
                    version: '1',
                    enabled: true,
                    local_setup: true,
                    local_e5: semanticEnabled(),
                    capabilities: { delta: false, events: false, inventory: true, verify: false },
                  },
                ],
              },
            }
          }
          if (result !== undefined) {
            if (result && typeof result === 'object' && Object.hasOwn(result, 'data')) return result as Reply
            return { data: result }
          }
          if (method === 'POST' && (path === '/principals' || path === '/invitations')) {
            const data = await createAccess(client, identity.issuer, path, body as Record<string, string>)
            return { data }
          }
          throw Error('NOT_FOUND')
        }
        if (method === 'GET') return mutate()
        const reopen =
          privateRoute && method !== 'DELETE'
            ? (id: string) => personal(client, actor, 'GET', '/' + path.split('/')[1] + '/' + id, {}, {})
            : path.startsWith('/collections') && method !== 'DELETE'
              ? (id: string) => settings(context(client, actor, 'GET', '/collections/' + id, {}, {}))
              : undefined
        return once(
          client,
          method + ' ' + path,
          req.headers['idempotency-key'] as string,
          [body, req.headers['if-match']],
          mutate,
          reopen,
        )
      }
      let { data, etag } = await route()
      if (path === '/local/answer') {
        // Keep inference outside the transaction. Recheck access below before sending the answer.
        await client.query('commit')
        data = await localAnswer(body as Parameters<typeof localAnswer>[0])
      }
      const status = op
        ? path === '/sources' && method === 'POST' && !(data as Body)?.reused
          ? 202
          : Number(Object.keys(op.responses)[0])
        : data === null
          ? 202
          : 200
      if (op) validateResponse(op, status, data)
      if (identity.expires <= Date.now() / 1000) throw Error('UNAUTHENTICATED')
      if (path !== '/local/answer') await client.query('commit')
      // A repeatable-read transaction cannot observe a concurrent revocation.
      if (recheck && actor) {
        await client.query('begin isolation level repeatable read')
        await client.query('set local role lake_control')
        if (strict) await client.query("set local lake.developer='strict'")
        if (sharedRead) await client.query("set local lake.shared_read='on'")
        await setPrincipal(client, actor)
        await loadSnapshot(client, actor, recheck)
          if (path === '/graph/analyze' && body.compare_snapshot_id)
            await loadSnapshot(client,actor,String(body.compare_snapshot_id))
        if (path === '/developer-context') {
          const fresh = await query(client, actor, path, body)
          if (JSON.stringify(fresh) !== JSON.stringify(data)) throw Error('SNAPSHOT_INVALIDATED')
        }
        if (path === '/contexts/compose') {
          const overlay = data as { files: { file_id: string; expires_at: Date }[] }
          await client.query("select set_config('lake.session_key',$1,true)", [
            createHash('sha256').update(token[1]).digest('hex'),
          ])
          const live = await client.query(
            'select file_id from lake.session_files where file_id=any($1::uuid[])',
            [overlay.files.map((f) => f.file_id)],
          )
          overlay.files = overlay.files.filter((f) => live.rows.some((r) => r.file_id === f.file_id))
        }
        if (identity.expires <= Date.now() / 1000) throw Error('UNAUTHENTICATED')
        await client.query('commit')
      }
      activate?.()
      if (etag) res.setHeader('etag', etag.startsWith('"') ? etag : JSON.stringify(String(etag)))
      res.writeHead(status).end(status === 204 || data === null ? undefined : JSON.stringify(data))
    } catch (e) {
      if (e instanceof RefreshRequired) await client.query('commit')
      else await client.query('rollback')
      throw e
    } finally {
      client.release()
    }
  } catch (error) {
    const { data, status } = publicError(error)
    if (status === 500) console.warn(JSON.stringify({ request: data.request_id, reason: 'internal_error' }))
    if (mcp && status !== 401 && status !== 403 && body.method === 'tools/call') {
      res.writeHead(200).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id ?? null,
          result: { isError: true, content: [{ type: 'text', text: JSON.stringify(data) }] },
        }),
      )
    } else res.writeHead(status).end(JSON.stringify(data))
  }
}
