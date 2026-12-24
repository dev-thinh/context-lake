import { defineConfig } from 'vitest/config'

import type { Reporter } from 'vitest/reporters'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'

const evidence: Reporter = {
  async onTestRunEnd(modules, errors, reason) {
    const files = modules.map((m) => ({
      file: m.relativeModuleId,
      state: m.state(),
      passed: Array.from(m.children.allTests('passed')).length,
      failed: Array.from(m.children.allTests('failed')).length,
      skipped: Array.from(m.children.allTests('skipped')).length,
    }))
    const p7 = files.filter((f) => f.file.replaceAll('\\', '/').includes('tests/p7/'))
    if (p7.length) {
      await mkdir('artifacts/p7', { recursive: true })
      if (
        files.some(
          (f) =>
            f.file.replaceAll('\\', '/').endsWith('tests/p5/hybrid.test.ts') &&
            f.passed &&
            !f.failed &&
            !f.skipped,
        )
      ) {
        await copyFile('artifacts/p5/quality.json', 'artifacts/p7/quality.json')
      }
      await writeFile(
        'artifacts/p7/results.json',
        JSON.stringify(
          {
            build: process.env.GITHUB_SHA ?? 'local',
            time: new Date().toISOString(),
            reason,
            errors: errors.length,
            database: process.env.TEST_DATABASE_URL ? 'PostgreSQL' : 'PGlite',
            liveServiceNow: false,
            files: p7,
          },
          null,
          2,
        ),
      )
    }
    const api = files.filter((f) => f.file.replaceAll('\\', '/').includes('tests/p6/'))
    if (api.length) {
      await mkdir('artifacts/p6', { recursive: true })
      await writeFile(
        'artifacts/p6/results.json',
        JSON.stringify({ reason, errors: errors.length, files: api }, null, 2),
      )
    }
    const retrieval = files.filter((f) => f.file.replaceAll('\\', '/').includes('tests/p5/'))
    if (retrieval.length) {
      await mkdir('artifacts/p5', { recursive: true })
      await writeFile(
        'artifacts/p5/results.json',
        JSON.stringify(
          {
            reason,
            errors: errors.length,
            files: retrieval,
            build: process.env.GITHUB_SHA ?? 'local',
            time: new Date().toISOString(),
            database: process.env.TEST_DATABASE_URL ? 'PostgreSQL' : 'PGlite',
          },
          null,
          2,
        ) + '\n',
      )
    }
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
