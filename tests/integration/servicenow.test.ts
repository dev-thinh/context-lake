import { it, expect } from 'vitest'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { environment, type Config } from '../../src/connectors/servicenow/runtime.ts'
import { createDiscovery } from '../../src/connectors/sdk.ts'

// Opt-in canary only. Use a test instance whose owner has approved every configured rule.
const manifest = process.env.SERVICENOW_TEST_MANIFEST
it.skipIf(!manifest)(
  'checks approved ServiceNow canaries through the worker transport',
  async () => {
    const config: Config = JSON.parse(await readFile(manifest!, 'utf8'))
    expect(config.instances.length).toBeGreaterThan(0)
    const env = environment(config, '')
    const evidence = []
    for (const i of config.instances) {
      const entry = await env.open({ ...i, redirect: 'error' })
      const sdk = createDiscovery(
        entry,
        {
          tenantId: i.tenant,
          connectionId: i.connection,
          configVersion: i.version,
          accessDomainId: i.domain,
          deadlineMs: Date.now() + 30000,
          maxBytes: 262144,
          maxRows: 100,
          signal: new AbortController().signal,
        },
        { clock: env.clock, current: () => true },
      )
      const probe = await sdk.probe()
      expect(probe.containerId === i.container).toBe(true)
      const available = []
      for await (const p of sdk.discover()) if (p.status === 'available') available.push(p.partition)
      expect(available.length).toBe(i.rules.length)
      evidence.push({ available })
    }
    await mkdir('artifacts/p3', { recursive: true })
    await writeFile('artifacts/p3/canaries.json', JSON.stringify(evidence))
  },
  120000,
)
