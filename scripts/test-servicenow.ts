import { spawnSync } from 'node:child_process'
if (!process.env.SERVICENOW_TEST_MANIFEST) {
  console.error('Set SERVICENOW_TEST_MANIFEST in .env.servicenow or the environment.')
  process.exit(1)
}
const result = spawnSync(
  process.execPath,
  ['node_modules/vitest/vitest.mjs', 'run', 'tests/integration/servicenow.test.ts'],
  { stdio: 'inherit' },
)
process.exitCode = result.status ?? 1
