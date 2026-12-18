import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { serve } from '../src/runtime/server.ts'
import { simulation } from '../src/runtime/simulation.ts'

export async function verifySync(tenantId: string, actorId: string, token: string) {
  const origin = 'https://demo.example.org',
    secret_ref = 'vault://' + tenantId + '/demo'
  process.env.CONNECTION_ORIGINS = JSON.stringify({ [origin]: 'demo' })
  const api = serve(false)
  const worker = serve(
    true,
    simulation(
      JSON.stringify({
        actor: { tenantId, actorId },
        refs: { [origin]: secret_ref },
        signingKey: randomUUID(),
      }),
    ),
  )
  try {
    await Promise.all([once(api, 'listening'), once(worker, 'listening')])
    const address = api.address()
    assert(address && typeof address !== 'string')
    const request = async (path: string, body?: unknown) => {
      const resp = await fetch('http://127.0.0.1:' + address.port + path, {
        headers: { authorization: 'Bearer ' + token, 'x-tenant-id': tenantId },
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
      })
      assert(resp.ok, path)
      const result = await resp.text()
      assert(!result.includes(secret_ref))
      return JSON.parse(result)
    }
    const wait = async (id: string) => {
      for (let i = 0; i < 80; i++) {
        const status = await request('/operations/' + id)
        if (status.stage === 'complete' || status.state === 'complete') return status
        assert(![status.state, status.stage].includes('failed'))
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      throw Error('operation_timeout')
    }
    const { workspace_id } = await request('/workspaces', { name: 'Fixture' })
    const { connection_id } = await request('/connections', {
      provider: 'servicenow',
      name: 'Fixture',
      access_domain_id: randomUUID(),
      base_url: origin,
      auth_type: 'oauth_client_credentials',
      secret_ref,
    })
    await wait((await request('/connections/' + connection_id + '/test', {})).operation_id)
    const { discovery_id } = await wait(
      (await request('/connections/' + connection_id + '/discover', {})).operation_id,
    )
    const catalog = await request('/discoveries/' + discovery_id)
    assert.equal(catalog.catalog[0].partition, 'demo')
    const proposal = {
      connection_id,
      discovery_id,
      interval_ms: 60000,
      selection: [{ partition: 'demo', fields: ['title'] }],
    }
    const { fingerprint } = await request('/sources/preview', proposal)
    const [a, b] = await Promise.all(
      [1, 2].map(() => request('/sources', { ...proposal, workspace_id, name: 'Demo', fingerprint })),
    )
    assert.equal(a.source_id, b.source_id)
    assert.equal((await wait(a.source_id)).parts[0].coverage, 'complete')
    console.log('PASS P2 runtime: test, discovery, approval race, worker and status')
  } finally {
    api.close()
    worker.close()
    await Promise.all([once(api, 'close'), once(worker, 'close')])
  }
}
