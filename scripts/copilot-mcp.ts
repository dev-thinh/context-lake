// Runs inside the single-user app container. stdout is exclusively JSON-RPC.
import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { copilotSession } from '../src/mcp/copilot.ts'

if (!['lake_local','lake_test'].includes(process.env.PGDATABASE ?? '')) throw Error('LOCAL_ONLY')
let auth: { tenant: string; token: string; until: number } | undefined
function credentials() {
  if (!auth || Date.now() >= auth.until) {
    const url = execFileSync(process.execPath, ['scripts/login.ts'], {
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
  const response = await fetch('http://127.0.0.1:8080/v1' + path, {
    method: body ? 'POST' : 'GET', redirect:'error', signal:AbortSignal.timeout(30000),
    headers:{Authorization:'Bearer '+token, 'X-Tenant-Id':tenant, 'Content-Type':'application/json'},
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await response.json()
  if (!response.ok) {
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
