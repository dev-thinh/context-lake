import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const docker = (...args: string[]) => execFileSync('docker',args,{encoding:'utf8'}).trim()
const password = randomUUID()
const name = 'lake-bench-'+randomUUID()
const container = docker('run','-d','--rm','--name',name,'-e','POSTGRES_PASSWORD='+password,
  '-e','POSTGRES_DB=lake_bench','-p','127.0.0.1::5432','pgvector/pgvector:0.8.1-pg17',
  '-c','work_mem=64MB','-c','shared_buffers=256MB')
try {
  const port = docker('port',container,'5432/tcp').split(':').at(-1)
  if (!port || !/^\d+$/.test(port) || port==='55432') throw Error('invalid port')
  const url = 'postgresql://postgres:'+password+'@127.0.0.1:'+port+'/lake_bench'
  for (let i=0;i<60;i++) {
    if (!spawnSync('docker',['exec',container,'pg_isready','-h','127.0.0.1','-U','postgres']).status) break
    await delay(500)
  }
  const run = spawnSync(process.execPath,['node_modules/vitest/vitest.mjs','run','--config','tests/perf/config.ts'],{
    stdio:'inherit',env:{...process.env,TEST_DATABASE_URL:url,LAKE_BENCH:name},
  })
  process.exitCode = run.status ?? 1
} finally {
  docker('rm','-f',container)
}
