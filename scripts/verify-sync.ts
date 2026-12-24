import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { e5Ids } from '../src/chunking/tokenizer.ts'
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
      const resp = await fetch('http://127.0.0.1:' + address.port + '/v1' + path, {
        headers: {
          authorization: 'Bearer ' + token, 'x-tenant-id': tenantId,
          ...(body ? { 'content-type': 'application/json', 'idempotency-key': randomUUID() } : {}),
        },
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
        if (status.state === 'succeeded') return status
        assert(!['failed', 'cancelled'].includes(status.state))
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      throw Error('operation_timeout')
    }
    const passage='needle ' + ' '.repeat(262135)
    const upload = async (key: string) => {
      const body = new FormData()
      body.set('file', new Blob([(passage + '\n\n').repeat(24)]), 'demo.txt')
      return fetch('http://127.0.0.1:' + address.port + '/v1/documents', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'x-tenant-id': tenantId, 'idempotency-key': key },
        body,
      })
    }
    const replies = await Promise.all([upload('first'), upload('second')])
    assert.equal(replies.filter((r) => r.status === 202).length, 1)
    const { operation_id, document_id } = await replies.find((r) => r.ok)!.json()
    for (let j = 0; j < 80; j++) {
      const op = await request('/operations/' + operation_id)
      if (op.state === 'succeeded') break
      assert.equal(op.state, 'queued')
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    assert.equal((await request('/documents/' + document_id + '/search?q=needle')).items.length, 24)
    console.log('PASS P3 concurrent 6 MiB uploads and private search')
    const runGraph = (...args: string[]) =>
      JSON.parse(
        execFileSync(process.execPath, ['scripts/graph.ts', ...args], {
          env: {
            ...process.env,
            TOKEN: token,
            TENANT: tenantId,
            DOCUMENT_ACTOR: JSON.stringify({ tenantId, actorId }),
          },
          encoding: 'utf8',
        }),
      )
    const graph = runGraph('snapshot', document_id, '--personal')
    assert.equal(graph.nodes.length, 25)
    assert.equal(graph.edges.length, 24)
    assert.equal(runGraph('snapshot', document_id).nodes.length, 0)
    const doc = graph.nodes.find((n: { id: string }) => n.id === document_id)
    assert.equal(runGraph('rebuild', doc.source, doc.epoch, doc.revision).indexed, 24)
    assert.deepEqual(runGraph('snapshot', document_id, '--personal'), graph)
    assert.equal(runGraph('path', document_id, document_id, graph.edges[0].to, '--personal').status, 'found')
    console.log('PASS P4 private snapshot, graph rebuild and path')
    assert.equal(runGraph('search', document_id, 'needle').items.length, 0)
    const found = runGraph('search', document_id, 'needle', '--personal')
    assert.equal(found.vector, 'disabled')
    assert.equal(found.items.length, 3)
    const opened = runGraph('inspect', document_id, found.items[0].id, '--personal')
    assert.equal(opened.items[0].version, found.items[0].version)
    assert.equal(opened.items[0].text.trim(), 'needle')
    const enriched = runGraph('enrich', doc.source, doc.epoch, 'e5-small-int8-v1', 'body', '24')
    assert.deepEqual(enriched.usage, { calls: 1, tokens: e5Ids(passage,'passage').length, attached: 1 })
    assert.equal(runGraph('enrich', doc.source, doc.epoch).usage.calls, 0)
    assert.equal(runGraph('enrich', doc.source, doc.epoch, 'off').planned.jobs, 0)
    console.log('PASS P5 scoped FTS, document cap and citation')
    const { workspace_id } = await request('/workspaces', { name: 'Fixture' })
    const { connection_id } = await request('/connections', {
      provider: 'servicenow',
      name: 'Fixture',
      access_domain_id: randomUUID(),
      base_url: origin,
      auth_type: 'oauth_client_credentials',
      secret_ref,
    })
    const connection = '/connections/' + connection_id
    await request(connection + '/test', {})
    for (let i = 0; (await request(connection)).status !== 'verified'; i++) {
      assert(i < 80, 'connection verification timeout')
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    const discovery = await request(connection + '/discover', {})
    await wait(discovery.operation_id)
    const { discovery_id } = discovery
    const catalog = await request('/discoveries/' + discovery_id)
    assert.equal(catalog.partitions[0].partition, 'demo')
    const proposal = {
      connection_id,
      discovery_id,
      sync_policy: { interval_seconds: 600, reconcile_seconds: 86400 },
      embedding_policy: { mode: 'off' },
      selection: [{ partition: 'demo', fields: ['title'] }],
    }
    const [a, b] = await Promise.all(
      [1, 2].map(() => request('/sources', { ...proposal, workspace_id, name: 'Demo' })),
    )
    assert.equal(a.source_id, b.source_id)
    await wait(a.operation_id ?? b.operation_id)
    assert.equal((await request('/sources/' + a.source_id + '/status')).coverage, 'complete')
    console.log('PASS P2 runtime: test, discovery, approval race, worker and status')
  } finally {
    api.close()
    worker.close()
    await Promise.all([once(api, 'close'), once(worker, 'close')])
  }
}
