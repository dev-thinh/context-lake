// Explicit local owner action. Never supply PDI credentials to the MCP process.
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { randomUUID } from 'node:crypto'
const file = (name: string) => readFileSync('.itsm/private/' + name, 'utf8').trim()
const { origin, source, tenantId } = JSON.parse(file('identity.json'))
const [tenant, token] = new URL(file('login-url')).hash.slice(1).split('/')
const env = parseEnv(readFileSync('.env', 'utf8'))
if (
  !token ||
  tenant !== tenantId ||
  !env.PDI_DEV_PASSWORD ||
  !env.PDI_DEV_USERNAME ||
  env.PDI_DEV_ORIGIN?.replace(/\/$/, '') !== origin
)
  throw Error('INVALID_LOCAL_SCOPE')
const url = 'http://127.0.0.1:' + (process.env.LAKE_NATIVE_PORT ?? '8787') + '/v1/local/pdi/' + source
const headers = {
  Authorization: 'Bearer ' + token,
  'X-Tenant-Id': tenant,
  'Content-Type': 'application/json',
}
const check = await fetch(url, { headers, redirect: 'error' })
const binding = await check.json()
if (!check.ok || binding.origin !== origin) throw Error(binding.error?.code || 'SCOPE_CHANGED')
const res = await fetch(url, {
  method: 'POST',
  redirect: 'error',
  signal: AbortSignal.timeout(140000),
  headers: { ...headers, 'Idempotency-Key': randomUUID() },
  body: JSON.stringify({ origin, identifier: env.PDI_DEV_USERNAME, secret: env.PDI_DEV_PASSWORD }),
})
const data = await res.json()
if (!res.ok || !data.readable) throw Error(data.error?.code || 'NO_VERIFIED_RECORDS')
console.log({ readable: data.readable, valid_until: data.valid_until })
