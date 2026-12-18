import { exportDevGraph } from './export-dev-graph.ts'
import { verifySamples } from './pdi-sandbox.ts'
import type { Sample } from '../src/connectors/servicenow/pdi.ts'
import { parseEnv } from 'node:util'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve4 } from 'node:dns/promises'
import { httpsWire } from '../src/connectors/servicenow/client.ts'
import { checkPdi } from '../src/connectors/servicenow/pdi.ts'
import { ConnectorError } from '../src/connectors/validation.ts'

const env = { ...parseEnv(await readFile('.env', 'utf8').catch(() => '')), ...process.env }
const single = process.argv[2]
if (single !== undefined && !['DEV', 'TEST'].includes(single)) throw Error('Use DEV or TEST')
const accounts = (single ? [single] : ['DEV', 'TEST']).map((label) => {
  const get = (key: string) => env['PDI_' + label + '_' + key] ?? ''
  return {
    label,
    origin: get('ORIGIN').replace(/\/$/, ''),
    username: get('USERNAME'),
    password: get('PASSWORD'),
  }
})
if (
  accounts.some(
    (a) => !/^https:\/\/dev[0-9]+\.service-now\.com$/.test(a.origin) || !a.username || !a.password,
  ) ||
  accounts[0].origin === accounts[1]?.origin
) {
  console.error('Check PDI_DEV_* and PDI_TEST_* in .env. Two distinct HTTPS PDI origins are required.')
  process.exit(1)
}
const results = []
const samples: Sample[][] = []
for (const { label, origin, username, password } of accounts) {
  try {
    const pins = await resolve4(new URL(origin).hostname)
    const parts: Sample[] = []
    const summary = await checkPdi(origin, username, password, httpsWire(origin, pins), (s) => parts.push(s))
    samples.push(parts)
    results.push({ label, ...summary })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code
    const failure =
      e instanceof ConnectorError
        ? e.code
        : ['EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'ETIMEOUT'].includes(code ?? '')
          ? 'dns'
          : 'transport'
    results.push({ label, failure })
    process.exitCode = 1
  }
}
let local
if (samples.length)
  try {
    local = await verifySamples(
      samples,
      single === 'DEV' && process.argv[3] === '--graph' ? exportDevGraph : undefined,
    )
  } catch {
    local = 'verification_failed'
    process.exitCode = 1
  }
const report = JSON.stringify({ local, at: new Date().toISOString(), method: 'GET', results }, null, 2)
await mkdir('artifacts/p3', { recursive: true })
await writeFile('artifacts/p3/pdi' + (single ? '-' + single : '') + '.json', report)
console.log(report)
