// Single-user Docker app or local ITSM API. stdout is exclusively JSON-RPC.
import { existsSync, readFileSync } from 'node:fs'
import { request } from 'node:http'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { copilotSession } from '../src/mcp/copilot.ts'

const itsm = process.argv[2] === '--itsm-local'
const socket = fileURLToPath(new URL('../.itsm/private/ui.sock', import.meta.url))
const socketRequired = itsm && process.argv.includes('--socket')
const localSocket = () => itsm && (socketRequired || existsSync(socket))
if (itsm) console.error('[context-lake] Native transport: ' + (localSocket() ? 'Unix socket' : 'loopback'))
if (!itsm && !['lake_local','lake_test'].includes(process.env.PGDATABASE ?? '')) throw Error('LOCAL_ONLY')
let auth: { tenant: string; token: string; until: number } | undefined
function credentials() {
  if (itsm || !auth || Date.now() >= auth.until) {
    const url = itsm ? readFileSync(new URL('../.itsm/private/login-url',import.meta.url),'utf8') : execFileSync(process.execPath, ['scripts/login.ts'], {
      encoding:'utf8', stdio:['ignore','pipe','ignore'], timeout:5000,
    })
    const [tenant,token] = new URL(url.trim()).hash.slice(1).split('/')
    if (!tenant || !token) throw Error('LOCAL_LOGIN_UNAVAILABLE')
    auth = {tenant,token,until:Date.now()+7*3600_000}
  }
  return auth
}
const handle = copilotSession(async (path,body) => {
  const {tenant,token} = credentials()
  // The SSH host and the container share files but have separate loopback interfaces.
  const useSocket = localSocket()
  const response = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request({
      ...(useSocket
        ? { socketPath: relative(process.cwd(), socket) }
        : { host: '127.0.0.1', port: itsm ? 8787 : 8080 }),
      path: '/v1' + path,
      method: body ? 'POST' : 'GET',
      signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + token, 'X-Tenant-Id': tenant, 'Content-Type': 'application/json' },
    }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { text += chunk })
      res.on('error', () => reject(Error('LAKE_RESPONSE_INTERRUPTED')))
      res.on('end', () => resolve({ status: res.statusCode ?? 500, text }))
    })
    req.on('error', (error) => reject(Error(error.name === 'AbortError'
      ? 'LAKE_TIMEOUT' : useSocket ? 'LAKE_SOCKET_UNAVAILABLE' : 'LAKE_HTTP_UNAVAILABLE')))
    req.end(body ? JSON.stringify(body) : undefined)
  })
  const data = JSON.parse(response.text)
  if (response.status < 200 || response.status >= 300) {
    if (response.status === 401) auth = undefined
    throw Error(data.error?.code ?? 'LAKE_UNAVAILABLE')
  }
  return data
})
const lines = createInterface({input:process.stdin,crlfDelay:Infinity})
for await (const line of lines) {
  if (!line.trim()) continue
  let reply
  try {
    if (line.length > 131072) throw Error('INPUT_TOO_LARGE')
    const request = JSON.parse(line)
    reply = await handle(request && typeof request === 'object' && !Array.isArray(request) ? request : {})
  } catch {
    reply = {jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}}
  }
  if (reply) process.stdout.write(JSON.stringify(reply)+'\n')
}
