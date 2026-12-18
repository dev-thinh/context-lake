import { expect, it } from 'vitest'
import { runConformance } from '../../src/connectors/conformance.js'
import { contractCases } from '../fixtures/contract-cases.js'
import { all, baseline } from '../fixtures/provider.js'

it.each([baseline, all])('runs mandatory checks regardless of capability set %#', async (caps) => {
  const report = await runConformance(contractCases(caps))
  expect(report.cases.filter((c) => !c.passed)).toEqual([])
  expect(report.passed).toBe(true)
  expect(report.cases.map((c) => c.scenario)).toEqual(
    expect.arrayContaining([
      'short',
      'empty',
      'loop',
      'duplicate',
      '403',
      '429',
      'scope',
      'aclChange',
      'expired',
      'missing',
      'timeout',
      'abort',
      'partial',
    ]),
  )
  expect(report.trace.filter((t) => t.scenario === 'short' && t.operation === 'scan')).toHaveLength(2)
  expect(JSON.stringify(report)).not.toMatch(/001|raw-|actor-private|secret|incident|title/)
  expect(await runConformance(contractCases(caps))).toEqual(report)
})

it('records every unsupported capability and verifies pre-I/O refusal', async () => {
  const report = await runConformance(contractCases(baseline))
  expect(
    report.cases
      .filter((c) => c.expected === 'unsupported')
      .map((c) => c.scenario)
      .sort(),
  ).toEqual(['delta', 'events', 'explicitDeletes', 'historicalRead', 'inventory', 'verify'])
  expect(
    report.trace.filter((t) =>
      ['verify', 'events', 'inventory', 'historicalRead', 'delta'].includes(t.scenario),
    ),
  ).toEqual([])
})

it('exercises conditional cases for advertised capabilities, including cursor expiry and stale history', async () => {
  const report = await runConformance(contractCases(all))
  expect(report.cases.map((c) => c.scenario)).toEqual(
    expect.arrayContaining([
      'delta',
      'expiredCursor',
      'inventory',
      'explicitDeletes',
      'verify',
      'historicalRead',
      'wrongVersion',
      'events',
      'unprovenDelete',
    ]),
  )
  expect(report.cases.some((c) => c.expected === 'unsupported')).toBe(false)
  expect(report.trace.filter((t) => t.scenario === 'events' && t.operation === 'decodeEvent')).toHaveLength(2)
})

it.each(['early', 'scope'] as const)('does not certify a faulty %s provider', async (fault) => {
  const report = await runConformance(contractCases(baseline, fault))
  expect(report.passed).toBe(false)
  expect(report.cases.find((c) => c.scenario === 'short')?.passed).toBe(false)
})

it('rejects a provider that claims history and silently returns latest', async () => {
  const report = await runConformance(contractCases(all, 'latest'))
  expect(report.passed).toBe(false)
  expect(report.cases.find((c) => c.scenario === 'historicalRead')?.passed).toBe(false)
})
