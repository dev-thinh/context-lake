import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
execFileSync(process.execPath,['scripts/model.ts'])
const project = 'lake-e2e-' + randomBytes(6).toString('hex')
const realChat = process.env.TEST_LOCAL_CHAT === '1'
const env = {
  ...process.env,
  COMPOSE_PROFILES: realChat ? 'llama' : '',
  LAKE_CHAT: realChat ? 'llama' : 'off',
  POSTGRES_PASSWORD: randomBytes(32).toString('hex'),
  LAKE_PORT: '8788',
  LAKE_DB: 'lake_test',
  LAKE_TEST_PROJECT: project,
}
const compose = (...args: string[]) =>
  execFileSync('docker', ['compose', '-p', project, '-f', 'compose.local.yaml', '-f', 'compose.e2e.yaml', ...args], {
    env,
    stdio: 'inherit',
  })
try {
  compose('up', '-d', '--wait')
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli')
  execFileSync(process.execPath, [cli, 'test', 'tests/e2e'], { env, stdio: 'inherit' })
} finally {
  // Only this run's randomly named disposable fixture volumes.
  compose('down', '--volumes')
}
