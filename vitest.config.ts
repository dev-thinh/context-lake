import { defineConfig } from 'vitest/config'

import type { Reporter } from 'vitest/reporters'
import { mkdir, writeFile } from 'node:fs/promises'

const evidence: Reporter = {
  async onTestRunEnd(modules, errors, reason) {
    if (!modules.some((m) => m.relativeModuleId.endsWith('evidence.test.ts'))) return
    const files = modules.map((m) => ({
      file: m.relativeModuleId,
      state: m.state(),
      passed: Array.from(m.children.allTests('passed')).length,
      failed: Array.from(m.children.allTests('failed')).length,
      skipped: Array.from(m.children.allTests('skipped')).length,
    }))
    await mkdir('artifacts/p1', { recursive: true })
    await writeFile(
      'artifacts/p1/results.json',
      JSON.stringify({ reason, errors: errors.length, files }, null, 2) + '\n',
    )
  },
}

export default defineConfig({
  test: {
    reporters: ['default', evidence],
    pool: 'threads',
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    hookTimeout: 30000,
    testTimeout: 15000,
  },
})
