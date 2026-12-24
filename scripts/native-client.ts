import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
const file = (name: string) => readFileSync('.itsm/private/' + name, 'utf8')
const url = new URL(file('login-url').trim())
const [tenant, token] = url.hash.slice(1).split('/')
if (url.origin !== 'http://127.0.0.1:' + (process.env.LAKE_NATIVE_PORT ?? '8787') || !token)
  throw Error('INVALID_LOCAL_LOGIN')
async function request(path: string, body?: object) {
  const response = await fetch(url.origin + '/v1' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token, 'X-Tenant-Id': tenant,
      ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() } : {}),
    },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(30000),
  })
  if (response.status === 401) throw Error('Session expired. Run pnpm native:login')
  const data = await response.json()
  if (!response.ok) throw Error(data.error?.code ?? 'REQUEST_FAILED')
  return data
}
if (process.argv[2] === 'status') {
  const { items } = await request('/sources')
  console.table(items, ['name', 'status', 'coverage', 'published_revision', 'covered_through'])
} else if (process.argv[2] === 'sync') {
  const { tenantId, source } = JSON.parse(file('identity.json'))
  if (tenantId !== tenant || !source) throw Error('INVALID_LOCAL_SCOPE')
  const { operation_id } = await request('/sources/' + source + '/sync', { mode: 'delta' })
  console.log('Queued', operation_id)
  const deadline = Date.now() + 600000
  for (;;) {
    if (Date.now() > deadline) throw Error('Sync still pending. Check the operation in the web UI.')
    const job = await request('/operations/' + operation_id)
    if (job.state === 'succeeded') break
    if (['failed', 'cancelled'].includes(job.state)) throw Error(job.fault ?? job.state)
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  console.log('Sync complete')
}
