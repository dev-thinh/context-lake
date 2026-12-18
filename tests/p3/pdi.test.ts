import { it, expect } from 'vitest'
import { checkPdi, type Sample } from '../../src/connectors/servicenow/pdi.ts'
import { verifySamples } from '../../scripts/pdi-sandbox.ts'
it('G3 scoped GET, two instances with identical IDs, delta, publication, graph, FTS and local revocation', async () => {
  const samples: Sample[][] = []
  for (const label of ['dev1', 'dev2']) {
    const parts: Sample[] = []
    const origin = 'https://' + label + '.service-now.com'
    let delta = 0
    const summary = await checkPdi(
      origin,
      'reader',
      'test',
      async (path, headers, body) => {
        expect(body).toBeUndefined()
        expect(headers.Authorization.startsWith('Basic ')).toBe(true)
        const url = new URL(path, origin)
        expect(url.searchParams.get('sysparm_fields')!.split(',')).not.toContain('script')
        const query = url.searchParams.get('sysparm_query')!
        const changed = query.includes('sys_updated_on>=')
        if (changed) delta++
        const part = url.pathname.split('/').pop()
        expect(
          query.startsWith(
            part === 'sys_db_object'
              ? 'name=incident^'
              : part === 'sys_dictionary'
                ? 'nameINincident,task^element=priority^'
                : 'collection=incident^',
          ),
        ).toBe(true)
        const upper = query.match(/sys_updated_on<([\d-]+ [\d:]+)/)![1]
        const time = new Date(Date.parse(upper.replace(' ', 'T') + 'Z') - 30000)
          .toISOString()
          .slice(0, 19)
          .replace('T', ' ')
        return {
          status: 200,
          count: 1,
          data: {
            result: [
              {
                sys_id: 'b'.repeat(32),
                sys_updated_on: time,
                name: 'incident',
                label: changed ? 'changed' : 'old',
                element: 'priority',
                collection: 'incident',
              },
            ],
          },
        }
      },
      (s) => parts.push(s),
    )
    expect(delta).toBe(6)
    expect(summary.requests).toBe(12)
    samples.push(parts)
  }
  expect(await verifySamples(samples)).toEqual(Array(2).fill({ nodes: 3, appliesTo: 1, revoked: true }))
}, 30000)
it('stops on first PDI denial', async () => {
  let requests = 0
  await expect(
    checkPdi('https://dev1.service-now.com', 'reader', 'fixture', async () => {
      requests++
      return { status: 401, data: null }
    }),
  ).rejects.toThrow('auth')
  expect(requests).toBe(1)
})
