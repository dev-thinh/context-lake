import { defineConfig } from 'vitest/config'

import type { Reporter } from 'vitest/reporters'
import { mkdir, writeFile } from 'node:fs/promises'

const evidence: Reporter = {
  async onTestRunEnd(modules, errors, reason) {
    const files = modules.map((m) => ({
      file: m.relativeModuleId,
      state: m.state(),
      passed: Array.from(m.children.allTests('passed')).length,
      failed: Array.from(m.children.allTests('failed')).length,
      skipped: Array.from(m.children.allTests('skipped')).length,
    }))
    const sync = files.filter((f) => f.file.includes('tests/p2/'))
    if (sync.length) {
      await mkdir('artifacts/p2', { recursive: true })
      await writeFile(
        'artifacts/p2/results.json',
        JSON.stringify({ reason, errors: errors.length, files: sync }, null, 2) + '\n',
      )
    }
    const graph = files.filter((f) => f.file.includes('tests/p4/'))
    if (graph.length) {
      await mkdir('artifacts/p4', { recursive: true })
      await writeFile(
        'artifacts/p4/results.json',
        JSON.stringify({ reason, errors: errors.length, files: graph }, null, 2) + '\n',
      )
    }
    const publication = files.filter((f) => f.file.includes('tests/p3/'))
    if (publication.length) {
      await mkdir('artifacts/p3', { recursive: true })
      await writeFile(
        'artifacts/p3/results.json',
        JSON.stringify(
          { reason, errors: errors.length, files: publication, liveInstance: 'not tested by fixtures' },
          null,
          2,
        ) + '\n',
      )
    }
    const foundation = files.filter((f) => f.file.includes('tests/p0/'))
    if (foundation.length) {
      await mkdir('artifacts/p0', { recursive: true })
      await writeFile(
        'artifacts/p0/results.json',
        JSON.stringify({ reason, errors: errors.length, files: foundation }, null, 2) + '\n',
      )
    }
    if (!modules.some((m) => m.relativeModuleId.endsWith('evidence.test.ts'))) return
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
    pool: process.env.TEST_DATABASE_URL ? 'threads' : 'forks',
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    hookTimeout: 30000,
    testTimeout: 15000,
  },
})
