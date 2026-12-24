import { resolve4 } from 'node:dns/promises'
import { request } from 'node:https'
import { isIPv4 } from 'node:net'
import { performance } from 'node:perf_hooks'
import { ConnectorError, ensure } from '../validation.ts'
import { hash } from '../../connections/manage.ts'
import { tables } from './tables.ts'

export type Binding = { tenant: string; connection: string; origin: string; version: string; ref: string }
export type Credential = { clientId: string; clientSecret: string; version: string }
type Reply = { bytes?: number; status: number; data: unknown; count?: number; retryAfterMs?: number }
export type Wire = (
  path: string,
  headers: Record<string, string>,
  body: string | undefined,
  signal: AbortSignal,
  cap: number,
) => Promise<Reply>
export function publicAddress(ip: string) {
  if (!isIPv4(ip)) return false
  const [a, b, c] = ip.split('.').map(Number)
  return (
    a > 0 &&
    a < 224 &&
    a !== 127 &&
    a !== 10 &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b < 32) &&
    !(a === 192 && (b === 168 || b === 0 || b === 88)) &&
    !(a === 100 && b >= 64 && b < 128) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113)
  )
}
// The personal verifier can only ask for the current authenticated user's identity.
export const selfPath = '/api/now/table/sys_user?' + new URLSearchParams({
  sysparm_query: 'sys_id=javascript:gs.getUserID()',
  sysparm_fields: 'sys_id,user_name',
  sysparm_limit: '2',
  sysparm_display_value: 'false',
})
// Resolve on every connection, then connect to the checked address with the original TLS name.
export function httpsWire(origin: string, pins: readonly string[]): Wire {
  const url = new URL(origin)
  ensure(
    url.protocol === 'https:' &&
      url.origin === origin &&
      !url.port &&
      /^[a-z0-9.-]+\.service-now\.com$/.test(url.hostname),
  )
  return async (path, headers, body, signal, cap) => {
    ensure(
      body !== undefined
        ? path === '/oauth_token.do'
        : path === selfPath || tables.some((t) => path.startsWith('/api/now/table/' + t.partition + '?')),
    )
    const addresses = await resolve4(url.hostname)
    ensure(addresses.length && addresses.every((a) => publicAddress(a) && pins.includes(a)), 'forbidden')
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const fail = () => reject(new ConnectorError('transient'))
      const req = request(
        {
          hostname: addresses[0],
          servername: url.hostname,
          port: 443,
          agent: false,
          rejectUnauthorized: true,
          path,
          signal,
          method: body === undefined ? 'GET' : 'POST',
          headers: { Host: url.hostname, Accept: 'application/json', ...headers },
        },
        (res) => {
          const status = res.statusCode ?? 0
          if (status !== 200) {
            const retry = res.headers['retry-after']
            const wait = retry
              ? /^\d+$/.test(retry)
                ? Number(retry) * 1000
                : Date.parse(retry) - Date.now()
              : 0
            res.destroy()
            resolve({
              status,
              data: null,
              retryAfterMs: Number.isSafeInteger(wait) ? Math.max(0, wait) : undefined,
            })
            return
          }
          let n = 0
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => {
            n += chunk.length
            if (n > cap) {
              reject(new ConnectorError('budget'))
              res.destroy()
              return
            }
            chunks.push(chunk)
          })
          res.on('error', fail)
          res.on('end', () => {
            try {
              const count = res.headers['x-total-count']
              resolve({
                bytes: n,
                status,
                data: JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))),
                count: typeof count === 'string' && /^\d+$/.test(count) ? Number(count) : undefined,
              })
            } catch {
              reject(new ConnectorError('invalid_data'))
            }
          })
        },
      )
      req.on('error', fail)
      req.setTimeout(10000, () => req.destroy())
      req.end(body)
    })
  }
}
type Token = { value: string; expires: number }
export class TokenCache {
  private slots = new Map<string, { key: string; token?: Token; loading?: Promise<Token> }>()
  invalidate(connection: string) {
    this.slots.delete(connection)
  }
  client(b: Binding, credential: Credential, wire: Wire, clock = () => performance.now()) {
    ensure(credential.clientId && credential.clientSecret && credential.version, 'auth')
    const key = hash([
      b.tenant,
      b.connection,
      b.version,
      b.ref,
      b.origin,
      credential.version,
      credential.clientId,
    ])
    const slot =
      this.slots.get(b.connection)?.key === key
        ? this.slots.get(b.connection)!
        : ({ key } as { key: string; token?: Token; loading?: Promise<Token> })
    this.slots.set(b.connection, slot)
    const check = () => ensure(this.slots.get(b.connection) === slot, 'scope_changed')
    const issue = async (signal: AbortSignal) => {
      const start = clock()
      const body = new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: credential.clientId,
        client_secret: credential.clientSecret,
      }).toString()
      const resp = await wire(
        '/oauth_token.do',
        { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal,
        16384,
      )
      check()
      if (resp.status === 429) throw new ConnectorError('throttled', resp.retryAfterMs)
      const data = resp.data as { access_token: string; token_type: string; expires_in: number }
      ensure(
        resp.status === 200 &&
          typeof data?.access_token === 'string' &&
          /^[\x21-\x7e]+$/.test(data.access_token) &&
          data.token_type?.toLowerCase() === 'bearer' &&
          Number.isSafeInteger(data.expires_in) &&
          data.expires_in > 0 &&
          data.expires_in <= 31536000,
        'auth',
      )
      const ttl = data.expires_in * 1000
      const expires = start + ttl - Math.min(60000, ttl * 0.1)
      ensure(expires > clock(), 'auth')
      return (slot.token = { value: data.access_token, expires })
    }
    return async (path: string, signal: AbortSignal, cap: number) => {
      for (let i = 0; i < 2; i++) {
        check()
        const token =
          slot.token && slot.token.expires > clock()
            ? slot.token
            : await (slot.loading ??= issue(signal).finally(() => {
                slot.loading = undefined
              }))
        check()
        const res = await wire(path, { Authorization: 'Bearer ' + token.value }, undefined, signal, cap)
        check()
        if (res.status === 401) {
          if (slot.token === token) slot.token = undefined
          continue
        }
        if (res.status === 429) throw new ConnectorError('throttled', res.retryAfterMs)
        if (res.status >= 500) throw new ConnectorError('transient')
        ensure(res.status === 200, 'forbidden')
        const result = (res.data as { result: unknown })?.result
        ensure(Array.isArray(result))
        return { result: result as Record<string, unknown>[], count: res.count }
      }
      throw new ConnectorError('auth')
    }
  }
}
