import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { resolve4 } from 'node:dns/promises'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Sql, Principal } from '../../db/transaction.ts'
import { requireAdmin } from '../../admin/memberships.ts'
import { bind, changeConnection } from '../../connections/manage.ts'
import { ConnectorError } from '../validation.ts'
import { httpsWire, publicAddress, TokenCache, type Binding, type Wire } from './client.ts'
import type { Instance, Rule } from './adapter.ts'
import { core, profiles } from './itsm.ts'
import { codeField, tables } from './tables.ts'

type Input = {
  base_url: string
  auth_type: string
  identifier: string
  secret: string
  partitions: string[]
  allow_code: boolean
  itsm?: boolean
}
type Secret = Pick<Input, 'auth_type' | 'identifier' | 'secret'>
type Stored = { instance: Instance; auth: Secret }
type Transport = (origin: string, pins: string[]) => Wire
export function originFor(raw: string, method: string) {
  const pattern =
    method === 'pdi_basic'
      ? /^https:\/\/dev[0-9]+\.service-now\.com\/?$/
      : /^https:\/\/[a-z0-9][a-z0-9-]*\.service-now\.com\/?$/
  if (!['pdi_basic', 'oauth_client_credentials'].includes(method) || !pattern.test(raw) || raw.trim() !== raw)
    throw Error('INVALID_REQUEST')
  return new URL(raw).origin
}
export function seal(key: Buffer, aad: string, value: object) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(aad))
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body])
}
export function unseal(key: Buffer, aad: string, envelope: Buffer) {
  const decipher = createDecipheriv('aes-256-gcm', key, envelope.subarray(0, 12))
  decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(envelope.subarray(12, 28))
  return JSON.parse(Buffer.concat([decipher.update(envelope.subarray(28)), decipher.final()]).toString())
}
function client(
  cache: TokenCache,
  binding: Binding,
  auth: Secret,
  wire: Wire,
): ReturnType<TokenCache['client']> {
  originFor(binding.origin, auth.auth_type)
  if (auth.auth_type === 'oauth_client_credentials')
    return cache.client(
      binding,
      { clientId: auth.identifier, clientSecret: auth.secret, version: binding.version },
      wire,
    )
  const Authorization = 'Basic ' + Buffer.from(auth.identifier + ':' + auth.secret).toString('base64')
  return async (path, signal, cap) => {
    const res = await wire(path, { Authorization }, undefined, signal, cap)
    if (res.status === 401) throw new ConnectorError('auth')
    if (res.status === 429) throw new ConnectorError('throttled', res.retryAfterMs)
    if (res.status >= 500) throw new ConnectorError('transient')
    if (res.status !== 200) throw new ConnectorError('forbidden')
    const result = (res.data as { result: Record<string, unknown>[] })?.result
    if (!Array.isArray(result)) throw new ConnectorError('invalid_data')
    return { result, count: res.count }
  }
}
// A single row per explicitly requested table establishes the canary. Never persist its content.
export async function prepare(
  input: Input,
  dns: (host: string) => Promise<string[]> = resolve4,
  transport: Transport = httpsWire,
) {
  const origin = originFor(input.base_url, input.auth_type)
  if (
    !input.identifier.trim() ||
    !input.secret ||
    /[\r\n:]/.test(input.identifier) ||
    /[\r\n]/.test(input.secret)
  )
    throw Error('INVALID_REQUEST')
  const selected = input.partitions.map((name) => tables.find((t) => t.partition === name))
  if (!selected.length || selected.includes(undefined)) throw Error('INVALID_REQUEST')
  const addresses = await dns(new URL(origin).hostname).catch(() => {
    throw Error('SOURCE_UNAVAILABLE')
  })
  if (!addresses.length || !addresses.every(publicAddress)) throw Error('INVALID_REQUEST')
  const get = client(
    new TokenCache(),
    { tenant: 'local', connection: randomUUID(), version: '1', ref: 'test', origin },
    input,
    transport(origin, addresses),
  )
  const rules: Rule[] = []
  const signal = AbortSignal.timeout(input.itsm ? 90000 : 30000)
  const unavailable: string[] = []
  for (const t of selected) {
    if (!t) throw Error('INVALID_REQUEST')
    const plan = input.itsm ? profiles.find((p) => p.partition === t.partition) : undefined
    if (input.itsm && !plan) throw Error('INVALID_REQUEST')
    const fields = (plan?.fields ?? t.fields).filter((f) => input.allow_code || !codeField(f))
    const params = new URLSearchParams({
      sysparm_limit: '1',
      sysparm_fields: fields.join(','),
      sysparm_exclude_reference_link: 'true',
      sysparm_display_value: 'false',
      sysparm_query: plan
        ? plan.query + '^ORDERBYsys_id'
        : (t.partition === 'sys_dictionary' ? 'elementISNOTEMPTY^' : '') + 'ORDERBYsys_id',
    })
    try {
      const { result, count } = await get('/api/now/table/' + t.partition + '?' + params, signal, 262144)
      const row = result[0]
      if (plan && !row && count === 0) {
        rules.push({
          partition: t.partition,
          fields,
          extended: t.extended,
          allowCode: true,
          canary: '',
          itsm: true,
          estimatedRows: 0,
        })
        continue
      }
      if (
        !row ||
        (plan && !plan.matches(row)) ||
        !t.mandatory.every((f) => Object.hasOwn(row, f)) ||
        typeof row.sys_id !== 'string' ||
        !/^[a-f0-9]{32}$/.test(row.sys_id)
      ) {
        unavailable.push(t.partition)
        continue
      }
      rules.push({
        partition: t.partition,
        fields: fields.filter((f) => Object.hasOwn(row, f)),
        canary: row.sys_id,
        extended: t.extended,
        allowCode: input.allow_code,
        ...(plan ? { itsm: true, estimatedRows: count } : {}),
      })
    } catch (error) {
      if (error instanceof ConnectorError) {
        if (error.code === 'auth') throw Error('SN_AUTH_FAILED')
        if (error.code === 'forbidden') {
          unavailable.push(t.partition)
          continue
        }
        if (error.code === 'throttled') throw Error('RATE_LIMITED')
      }
      throw Error('SOURCE_UNAVAILABLE')
    }
  }
  if (!rules.length) throw Error('SN_ACCESS_DENIED')
  return { origin, addresses, rules, unavailable }
}
export async function masterKey(root: string, existing: boolean) {
  const path = join(root, 'servicenow.key')
  if (!existing)
    try {
      await writeFile(path, randomBytes(32), { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  const key = await readFile(path)
  if (key.length !== 32) throw Error('invalid_local_key')
  return key
}
type RecordRow = { connection_id: string; config_version: string; envelope: Buffer }
export function localSnow(
  actor: Principal,
  key: Buffer,
  rows: RecordRow[],
  origins: Map<string, string>,
  dns: (host: string) => Promise<string[]> = resolve4,
  transport: Transport = httpsWire,
  additionalReaders: string[] = [],
) {
  const manualOrigins = new Set(origins.keys())
  const instances = new Map<string, Instance>()
  const sealed = new Map<string, RecordRow>()
  const cache = new TokenCache()
  const binding = (id: string, version: string) => JSON.stringify([actor.tenantId, id, version])
  const decode = (row: RecordRow) =>
    unseal(key, binding(row.connection_id, row.config_version), row.envelope) as Stored
  function install(row: RecordRow) {
    const { instance } = decode(row)
    cache.invalidate(row.connection_id)
    instances.set(row.connection_id, instance)
    sealed.set(row.connection_id, row)
    origins.set(instance.origin, instance.container)
  }
  rows.forEach(install)
  return {
    instances,
    personal: undefined as import('./personal.ts').PersonalVerifier | undefined,
    origins,
    fingerprint: (body: object) => createHmac('sha256', key).update(JSON.stringify(body)).digest('hex'),
    get(i: Instance, b: Binding, wire: Wire) {
      const row = sealed.get(i.connection)
      if (!row || row.config_version !== b.version) throw Error('scope_changed')
      return client(cache, b, decode(row).auth, wire)
    },
    forget(id: string) {
      const i = instances.get(id)
      instances.delete(id)
      sealed.delete(id)
      cache.invalidate(id)
      if (i && !manualOrigins.has(i.origin) && ![...instances.values()].some((x) => x.origin === i.origin))
        origins.delete(i.origin)
    },
    stats: async (): Promise<Record<string, unknown>[]> => [],
    catalog() {
      return {
        core,
        tables: tables.map((t) => t.partition),
        connections: [...sealed.values()].map((row) => {
          const { instance, auth } = decode(row)
          return {
            connection_id: instance.connection,
            itsm: !!instance.rules[0]?.itsm,
            auth_type: auth.auth_type,
            partitions: instance.rules.map((r) => r.partition),
            allow_code: instance.rules.some((r) => r.allowCode),
            valid_until: instance.validUntil,
          }
        }),
      }
    },
    async save(
      db: Sql,
      request: (Input & { name: string }) | { scope: 'itsm_core'; allow_code: true },
      id?: string,
      match?: string,
    ) {
      const old = id ? instances.get(id) : undefined
      let input: Input & { name: string }
      if ('scope' in request) {
        if (
          !old ||
          request.scope !== 'itsm_core' ||
          request.allow_code !== true ||
          Date.parse(old.validUntil) <= Date.now()
        )
          throw Error('INVALID_REQUEST')
        const auth = decode(sealed.get(old.connection)!).auth
        input = {
          ...auth,
          base_url: old.origin,
          name: 'ITSM Core',
          partitions: profiles.map((p) => p.partition),
          allow_code: true,
          itsm: true,
        }
      } else if (old?.rules[0]?.itsm) {
        if (!request.allow_code) throw Error('INVALID_REQUEST')
        input = { ...request, partitions: profiles.map((p) => p.partition), itsm: true }
      } else input = { ...request, itsm: false }
      if (!input.name.trim() || (id && (!old || old.origin !== originFor(input.base_url, input.auth_type))))
        throw Error('INVALID_REQUEST')
      if (old && match !== '"' + old.version + '"') throw Error('VERSION_CONFLICT')
      const { origin, addresses, rules, unavailable } = await prepare(input, dns, transport)
      await requireAdmin(db)
      if (input.itsm && !rules.some((r) => r.partition === 'sys_db_object' && r.canary))
        throw Error('SN_ACCESS_DENIED')
      const ref = 'vault://' + actor.tenantId + '/local-' + randomUUID()
      const domain = old?.domain ?? randomUUID()
      const container = origins.get(origin) ?? randomUUID()
      let connection: string, version: string
      if (old) {
        const current = (
          await db.query(
            'select config_version from lake.connections where connection_id=$1 and state<>$2 for update',
            [old.connection, 'removed'],
          )
        ).rows[0]
        if (!current || String(current.config_version) !== old.version) throw Error('VERSION_CONFLICT')
        const rotated = await changeConnection(db, old.connection, 'rotate', ref)
        version = String(rotated.config_version)
        connection = old.connection
      } else {
        const created = await bind(
          db,
          {
            provider: 'servicenow',
            name: input.name.trim(),
            base_url: origin,
            access_domain_id: domain,
            auth_type: input.auth_type,
            secret_ref: ref,
          },
          new Map([[origin, container]]),
          true,
        )
        connection = created.connection_id
        version = created.config_version
      }
      const permitted = rules.flatMap((r) => r.fields.map((f) => r.partition + '.' + f))
      const readers = Object.fromEntries([actor.actorId, ...additionalReaders].map((a) => [a, permitted]))
      const instance: Instance = {
        origin,
        tenant: actor.tenantId,
        container,
        connection,
        domain,
        version,
        ref,
        addresses,
        rules,
        readers,
        validUntil: new Date(Date.now() + 30 * 86400000).toISOString(),
      }
      const auth: Secret = { auth_type: input.auth_type, identifier: input.identifier, secret: input.secret }
      const envelope = seal(key, binding(connection, version), { instance, auth })
      await db.query(
        `insert into lake.local_connections values($1,$2,$3,$4) on conflict(tenant_id,connection_id)
 do update set config_version=excluded.config_version,envelope=excluded.envelope`,
        [actor.tenantId, connection, version, envelope],
      )
      return {
        reply: { data: { connection_id: connection, config_version: version, unavailable }, etag: version },
        activate: () => install({ connection_id: connection, config_version: version, envelope }),
      }
    },
    owner: actor,
  }
}
export type LocalSnow = ReturnType<typeof localSnow>
