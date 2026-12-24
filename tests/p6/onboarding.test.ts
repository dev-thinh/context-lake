import { it, expect } from 'vitest'
import { randomBytes } from 'node:crypto'
import { originFor, seal, unseal, prepare } from '../../src/connectors/servicenow/local.ts'
const host = 'https://dev123.service-now.com'
const basic = {
  base_url: host,
  auth_type: 'pdi_basic',
  identifier: 'reader',
  secret: 'test-only',
  partitions: ['sys_db_object'],
  allow_code: false,
}
it('restricts the local password flow to PDI and refuses malformed hosts', () => {
  expect(originFor(host + '/', 'pdi_basic')).toBe(host)
  expect(originFor('https://acme.service-now.com', 'oauth_client_credentials')).toBe(
    'https://acme.service-now.com',
  )
  for (const bad of [
    'https://acme.service-now.com',
    host + '.evil.org',
    host + ':444',
    host + '/login',
    host + '@localhost',
    'http://dev123.service-now.com',
  ])
    expect(() => originFor(bad, 'pdi_basic')).toThrow()
})
it('seals credentials against a separate key and connection binding', () => {
  const key = randomBytes(32)
  const value = seal(key, 'binding', basic)
  expect(value.toString()).not.toContain(basic.secret)
  expect(unseal(key, 'binding', value)).toEqual(basic)
  expect(() => unseal(key, 'other', value)).toThrow()
  value[20] ^= 1
  expect(() => unseal(key, 'binding', value)).toThrow()
})
it('rejects private DNS, invalid logins, unreadable mandatory columns and skipped code consent', async () => {
  const dns = async () => ['8.8.8.8']
  const denied = async () => ({ status: 401, data: null })
  await expect(
    prepare(
      basic,
      async () => ['127.0.0.1'],
      () => denied,
    ),
  ).rejects.toThrow('INVALID_REQUEST')
  await expect(prepare(basic, dns, () => denied)).rejects.toThrow('SN_AUTH_FAILED')
  await expect(
    prepare(basic, dns, () => async () => ({ status: 200, data: { result: [{ sys_id: 'a'.repeat(32) }] } })),
  ).rejects.toThrow('SN_ACCESS_DENIED')
  const result = await prepare({ ...basic, partitions: ['sys_script'] }, dns, () => async () => ({
    status: 200,
    count: 1,
    data: {
      result: [
        {
          sys_id: 'a'.repeat(32),
          sys_updated_on: '2026-01-01 00:00:00',
          name: 'test',
          collection: 'incident',
          script: 'ignore',
        },
      ],
    },
  }))
  expect(result.rules[0].fields).not.toContain('script')
})
