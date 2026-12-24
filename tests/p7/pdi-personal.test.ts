import { it, expect } from 'vitest'
import { checkPersonal, stillPublished } from '../../src/connectors/servicenow/personal.ts'
import { selfPath, type Wire } from '../../src/connectors/servicenow/client.ts'
import { hash } from '../../src/connections/manage.ts'

const login = { origin: 'https://dev12345.service-now.com', identifier: 'fixture', secret: 'offline' }
const row = { name: 'demo', sys_id: 'a'.repeat(32), sys_updated_on: '2026-01-01 00:00:00' }
const selection = [{ partition: 'sys_db_object', fields: Object.keys(row) }]
const published = [{
  external_id: 'sys_db_object/' + row.sys_id, resource_id: 'sample', version_id: 'head',
  native_version: row.sys_updated_on + '-' + hash(row),
}]
const check = (wire: Wire) => checkPersonal(wire, login, selection, published, AbortSignal.timeout(3000))
const self = { user_name: 'fixture', sys_id: 'b'.repeat(32) }

it('retains verified versions across a no-op sync and excludes replaced, added and removed records', async () => {
  const { records } = await check(async path => ({
    status: 200, data: { result: path === selfPath ? [self] : [row] },
  }))
  expect(records).toHaveLength(1)
  const added = { ...published[0], resource_id: 'added' }
  expect(stillPublished(records, published, [added, ...published])).toEqual(records)
  expect(stillPublished(records, published, [])).toEqual([])
  for (const field of ['version_id', 'native_version', 'external_id', 'resource_id'])
    expect(stillPublished(records, published, [{ ...published[0], [field]: 'changed' }])).toEqual([])
})

it('verifies only the signed-in user and never uses a client-provided field list or identity', async () => {
  for (const result of [[], [self, self], [{ ...self, user_name: 'another' }]])
    await expect(check(async () => ({ status: 200, data: { result } }))).rejects.toThrow('SN_ACCESS_DENIED')
  await expect(check(async () => ({ status: 401, data: {} }))).rejects.toThrow('SN_AUTH_FAILED')
})

it('excludes stale, masked and unknown versions and grants neither history nor comparison', async () => {
  for (const candidate of [{ ...row, name: 'changed' }, { ...row, sys_id: 'c'.repeat(32) }, { sys_id: row.sys_id }, row]) {
    const answer = await check(async path => ({
      status: 200, data: { result: path === selfPath ? [self] : [candidate] },
    }))
    expect(answer.records).toEqual(candidate === row ? [{
      resource_id: 'sample', version_id: 'head', fields: Object.keys(row), history: false, compare: false,
    }] : [])
  }
})
