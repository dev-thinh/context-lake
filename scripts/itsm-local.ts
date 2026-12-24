// Bridge the existing private ITSM source into the same application as Docker.
import { readFileSync } from 'node:fs'
import { writeFile, rename } from 'node:fs/promises'
import { parseEnv } from 'node:util'
import { sign, type KeyObject } from 'node:crypto'
import { resolve4 } from 'node:dns/promises'
import type pg from 'pg'
import { hash } from '../src/connections/manage.ts'
import { devTransport } from '../src/connectors/servicenow/itsm.ts'
import { httpsWire } from '../src/connectors/servicenow/client.ts'
import type { Instance } from '../src/connectors/servicenow/adapter.ts'

// The original scope digest includes JSON property order. DNS pins belong to the wire.
export function itsmInstance(
  { tenantId, actorId, connection, origin, domain, validUntil }: {
    tenantId: string; actorId: string; connection: string; origin: string; domain: string; validUntil: string
  },
  rules: Instance['rules'],
): Instance {
  const readers = { [actorId]: rules.flatMap((r) => r.fields.map((f) => r.partition + '.' + f)) }
  return {
    tenant: tenantId,
    connection,
    origin,
    domain,
    version: '1',
    container: 'itsm-dev',
    addresses: [],
    ref: 'vault://' + tenantId + '/dev-env',
    validUntil,
    rules,
    readers,
    delta: true,
  }
}

export async function existingItsm(db: pg.Client, dir: string) {
  const state = JSON.parse(readFileSync(dir + '/identity.json', 'utf8'))
  const { tenantId, actorId, connection, origin, domain, validUntil } = state
  const rules: Instance['rules'] = state.rules
  if (!/^https:\/\/dev\d+\.service-now\.com$/.test(origin) || !(Date.parse(validUntil) > Date.now()))
    throw Error('ITSM_SCOPE_EXPIRED_OR_INVALID')
  const check = await db.query(
    `select c.config_version from lake.connections c join lake.principals p using(tenant_id)
     where c.tenant_id=$1 and c.connection_id=$2 and p.principal_id=$3
     and p.issuer='local-itsm' and p.subject='dev' and not p.locked
     and c.origin=$4 and c.permission_domain=$5 and c.config_version=1 and c.state<>'removed'`,
    [tenantId, connection, actorId, origin, domain],
  )
  if (check.rowCount !== 1) throw Error('ITSM_OWNER_OR_CONNECTION_UNAVAILABLE')
  const instance = itsmInstance(state, rules)
  const pins = await resolve4(new URL(origin).hostname)
  const wire: typeof httpsWire = (base, addresses) =>
    httpsWire(base, base === origin && addresses === instance.addresses ? pins : addresses)
  return {
    tenantId: String(tenantId), actorId: String(actorId), instance, wire,
    scoped(i: Instance) {
      if (i !== instance) return
      const env = parseEnv(readFileSync('.env', 'utf8'))
      if (env.PDI_DEV_ORIGIN?.replace(/\/$/, '') !== origin) throw Error('scope_changed')
      const dev = devTransport(wire(origin, i.addresses), env.PDI_DEV_USERNAME ?? '',
        env.PDI_DEV_PASSWORD ?? '', state.includes, rules.find((r) => r.partition === 'sys_script')?.fields)
      return {
        get: dev.get,
        version: hash(['itsm-core', dev.plans.map((p) => [p.partition, p.query]), env.PDI_DEV_USERNAME]),
      }
    },
  }
}

export async function nativeLogin(dir: string, key: KeyObject, tenant: string, iss: string, sub: string, port: string) {
  const file = dir + '/login-url'
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  async function issue() {
    const data = encode({ alg: 'RS256' }) + '.' +
      encode({ iss, sub, aud: 'lake', exp: Math.floor(Date.now() / 1000) + 28800 })
    const jwt = data + '.' + sign('RSA-SHA256', Buffer.from(data), key).toString('base64url')
    await writeFile(file + '.tmp', 'http://127.0.0.1:' + port + '/#' + tenant + '/' + jwt + '\n', { mode: 0o600 })
    await rename(file + '.tmp', file)
  }
  await issue()
  let pending = Promise.resolve()
  process.on('SIGUSR2', () => {
    pending = pending.then(issue).catch(() => console.warn('login_failed'))
  })
}
