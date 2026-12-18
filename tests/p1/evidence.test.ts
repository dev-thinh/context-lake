import { mkdir, writeFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { runConformance } from '../../src/connectors/conformance.js'
import { normalizeBatch } from '../../src/resources/normalize.js'
import { contractCases } from '../fixtures/contract-cases.js'
import { profile, upsert } from '../fixtures/resource-pages.js'
import { all, baseline } from '../fixtures/provider.js'
import { database } from '../fixtures/payments.js'

const db = database()
it('captures only catalog metadata and synthetic G1 evidence', async () => {
  const q = db()
  const tables = (
    await q.query(`select relname,relrowsecurity,relforcerowsecurity from pg_class
    where relnamespace='lake'::regnamespace and relkind='r' order by relname`)
  ).rows
  const roles = (
    await q.query(`select rolname,rolsuper,rolbypassrls,rolcanlogin from pg_roles
    where rolname in ('lake_api','lake_worker','lake_reader','lake_control') order by rolname`)
  ).rows
  const schema = (await q.query('select version,checksum from public.lake_migrations order by version')).rows
  const engine = (await q.query("select current_setting('server_version') as version")).rows[0]
  const extensions = (
    await q.query("select extname,extversion from pg_extension where extname in ('btree_gist','vector')")
  ).rows
  expect(tables.length).toBeGreaterThan(10)
  expect(tables.every((t) => t.relrowsecurity && t.relforcerowsecurity)).toBe(true)
  expect(roles).toHaveLength(4)
  expect(roles.every((r) => !r.rolsuper && !r.rolbypassrls && !r.rolcanlogin)).toBe(true)
  expect(extensions).toHaveLength(2)
  const minimal = await runConformance(contractCases(baseline))
  const full = await runConformance(contractCases(all))
  const early = await runConformance(contractCases(baseline, 'early'))
  const drift = await runConformance(contractCases(baseline, 'scope'))
  expect([minimal.passed, full.passed, early.passed, drift.passed]).toEqual([true, true, false, false])
  const sample = normalizeBatch([{ ...upsert(), fields: { title: 'Cafe\u0301' } }, { grant: true }], profile)
  expect(sample.coverage).toBe('partial')
  const artifacts = {
    rls: { engine, extensions, roles, tables },
    capabilities: { baseline, all },
    normalized: sample,
    conformance: { minimal, full, negative: { early: early.passed, drift: drift.passed } },
    run: {
      build: process.env.GITHUB_SHA ?? 'local',
      timestamp: new Date().toISOString(),
      node: process.version,
      command: 'pnpm exec vitest run tests/p0 tests/p1 tests/p2 tests/p3',
      schema,
      fixtures: ['payments', 'resource-pages', 'contract-cases'],
      database: process.env.TEST_DATABASE_URL ? 'PostgreSQL via pg' : 'PGlite (WASM)',
      review: 'pending',
      gate: 'G0 and independent G1 approvals outstanding',
      reports: ['rls.json', 'capabilities.json', 'normalized.json', 'conformance.json', 'results.json'],
    },
  }
  await mkdir('artifacts/p0', { recursive: true })
  await writeFile('artifacts/p0/rls.json', JSON.stringify(artifacts.rls, null, 2) + '\n')
  await mkdir('artifacts/p1', { recursive: true })
  for (const [name, data] of Object.entries(artifacts)) {
    await writeFile('artifacts/p1/' + name + '.json', JSON.stringify(data, null, 2) + '\n')
  }
})
