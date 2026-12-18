import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { database, ids, seed, scope } from '../fixtures/payments.ts'
import { TokenCache, publicAddress, type Wire } from '../../src/connectors/servicenow/client.ts'
import { adapter, type Instance } from '../../src/connectors/servicenow/adapter.ts'
import { environment, type Config } from '../../src/connectors/servicenow/runtime.ts'
import { tables } from '../../src/connectors/servicenow/tables.ts'
import { bind, requestProbe, approve, preview } from '../../src/connections/manage.ts'
import { probeNext } from '../../src/connections/discover.ts'
import { grant } from '../../src/auth/authorize.ts'
import { runNext, type Transaction } from '../../src/sync/scan.ts'
import { refresh } from '../../src/sync/inbox.ts'
import { fakeClock } from '../fixtures/fake-clock.ts'
import { target } from '../fixtures/provider.ts'
const db = database()
const sys = 'a'.repeat(32)
const rule = {
  partition: 'sys_db_object',
  fields: ['sys_id', 'sys_updated_on', 'name', 'label'],
  canary: sys,
}
const instance: Instance = {
  origin: 'https://dev.service-now.com',
  container: 'dev',
  domain: ids.domain,
  tenant: ids.t1,
  connection: ids.cn,
  version: '1',
  ref: 'vault://' + ids.t1 + '/test',
  addresses: [],
  validUntil: '2099-01-01T00:00:00Z',
  readers: { [ids.a]: rule.fields.map((f) => rule.partition + '.' + f) },
  rules: [rule],
}
const secret = { clientId: 'fixture', clientSecret: 'test', version: '1' }
const token = { status: 200, data: { access_token: 'fixtureToken', expires_in: 100, token_type: 'Bearer' } }
const signal = new AbortController().signal
it('G3.5 single flight, expiry, separate instances and bounded 401, 403 and redirect handling', async () => {
  const cache = new TokenCache()
  let n = 0,
    gets = 0,
    now = 0,
    status = 200
  const wire: Wire = async (path, headers, body) => {
    if (body) {
      expect(path).toBe('/oauth_token.do')
      n++
      return token
    }
    gets++
    expect(headers.Authorization).toBe('Bearer fixtureToken')
    return { status, data: { result: [] } }
  }
  const get = cache.client(instance, secret, wire, () => now)
  const read = () => get('/api/now/table/sys_db_object?x', signal, 200)
  await Promise.all(Array.from({ length: 20 }, read))
  expect(n).toBe(1)
  now = 91000
  await read()
  expect(n).toBe(2)
  await cache.client(
    { ...instance, connection: ids.cn2, origin: 'https://b.service-now.com' },
    { ...secret, clientId: 'second' },
    wire,
  )('/api/now/table/sys_db_object?x', signal, 200)
  expect(n).toBe(3)
  for (const code of [401, 403, 302]) {
    status = code
    const before = gets
    await expect(read()).rejects.toThrow()
    expect(gets - before).toBe(code === 401 ? 2 : 1)
  }
  cache.invalidate(instance.connection)
  await expect(read()).rejects.toThrow('scope_changed')
  for (const ip of ['127.0.0.1', '169.254.169.254', '10.0.0.1', '192.168.1.1', '::1'])
    expect(publicAddress(ip)).toBe(false)
})
it.each(tables)('G3.5 probes only declared fields for $partition', async (t) => {
  const i = {
    ...instance,
    rules: [{ partition: t.partition, canary: sys, fields: t.mandatory, extended: t.extended }],
  }
  const { connector } = adapter(
    i,
    async (path) => {
      expect(path.startsWith('/api/now/table/' + t.partition + '?')).toBe(true)
      return {
        result: [
          {
            ...Object.fromEntries(t.mandatory.map((f) => [f, 'v'])),
            sys_id: sys,
            sys_updated_on: '2025-01-01 00:00:00',
          },
        ],
        count: 1,
      }
    },
    'v1',
  )
  const ctx = target({
    tenantId: i.tenant,
    connectionId: i.connection,
    configVersion: '1',
    accessDomainId: i.domain,
  })
  expect((await connector.probe(ctx)).containerId).toBe('dev')
})
it('G3.5 compares 101 equal timestamps in two orders, rejects hidden fields and drift', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({
    sys_id: i.toString(16).padStart(32, '0'),
    sys_updated_on: '2025-12-31 00:00:00',
    name: 'a',
    label: 'visible',
  }))
  const { connector, independent } = adapter(
    instance,
    async (path) => {
      const offset = Number(new URL(path, instance.origin).searchParams.get('sysparm_offset'))
      return { result: rows.slice(offset, offset + 100), count: 101 }
    },
    '1',
  )
  const t = target({
    tenantId: ids.t1,
    connectionId: ids.cn,
    accessDomainId: ids.domain,
    configVersion: '1',
    fields: rule.fields,
    partition: rule.partition,
    filterVersion: 'none',
  })
  for (const bad of ['', 'missing', 'changed']) {
    const window = await connector.begin(t, 'initial')
    let count = 0
    for (let index = 0; index < 4; index++) {
      if (index === 2 && bad === 'missing') Reflect.deleteProperty(rows[0], 'label')
      if (index === 2 && bad === 'changed') rows[0].label = 'other'
      const pending = connector.scan(t, { mode: 'initial', window })
      if (index === 2 && bad === 'missing') {
        await expect(pending).rejects.toThrow('forbidden')
        rows[0].label = 'visible'
        break
      }
      if (index === 3 && bad === 'changed') {
        await expect(pending).rejects.toThrow('incomplete')
        break
      }
      const page = await pending
      count += page.rows.length
      if (index === 3) {
        expect(page.state).toBe('complete')
        expect(count).toBe(101)
        expect(independent.size).toBe(101)
      }
    }
  }
})
it('G3.4 publishes with field permissions to shared workspaces, revokes one and blocks uncertain disappearance', async () => {
  const q = db()
  await seed(q)
  const root = await mkdtemp('/tmp/snow-')
  const clock = fakeClock()
  const control = async () => {
    await q.query('set local role lake_control')
  }
  const tx: Transaction = async (fn) => {
    await scope(q)
    return fn(q)
  }
  try {
    await q.query('reset role')
    await q.query('update lake.principals set administrator=true where principal_id=$1', [ids.a])
    await control()
    const { connection_id } = await bind(
      q,
      {
        base_url: instance.origin,
        name: 'demo',
        secret_ref: instance.ref,
        access_domain_id: ids.domain,
        provider: 'servicenow',
        auth_type: 'oauth_client_credentials',
      },
      new Map([[instance.origin, 'dev']]),
    )
    const config: Config = {
      actor: { tenantId: ids.t1, actorId: ids.a },
      vaultRoot: root,
      instances: [
        {
          ...instance,
          connection: connection_id,
          readers: { ...instance.readers, [ids.c]: ['sys_db_object.name'] },
        },
      ],
    }
    const record = {
      sys_id: sys,
      sys_updated_on: '2025-01-01 00:00:00',
      name: 'alphatable',
      label: 'hiddenword',
    }
    let unauthorized = false
    let missing = false
    const env = environment(
      config,
      root,
      async () => secret,
      () => async (path, _h, body) => {
        if (body) return token
        if (unauthorized) return { status: 401, data: {} }
        const result = missing && !path.includes('sysparm_limit=1&') ? [] : [record]
        return { status: 200, count: result.length, data: { result } }
      },
      clock.now,
    )
    await requestProbe(q, connection_id, 'test')
    expect((await tx((db) => probeNext(db, env)))?.ok).toBe(true)
    await control()
    await requestProbe(q, connection_id, 'discover')
    const discovery_id = String((await tx((db) => probeNext(db, env)))?.discovery_id)
    await control()
    const p = { connection_id, discovery_id, selection: [rule], interval_ms: 60000 }
    const previewed = await preview(q, p)
    const { source_id } = await approve(q, p, previewed.fingerprint, ids.payments, 'source', clock.now())
    expect((await approve(q, p, previewed.fingerprint, ids.support, 'source', clock.now())).source_id).toBe(
      source_id,
    )
    const target = { source: source_id, domain: ids.domain, workspace: ids.payments }
    await grant(q, target, ids.a, 'read', null)
    await grant(q, { ...target, workspace: ids.support }, ids.c, 'read', null)
    expect(await runNext(tx, env)).toBe('complete')
    const lookup = async (actor: string, workspace: string, word: string) => {
      await scope(q, ids.t1, actor, 'lake_api')
      return (await q.query('select * from lake.lexical($1,$2,$3)', [workspace, source_id, word])).rows.length
    }
    expect(await lookup(ids.a, ids.payments, 'hiddenword')).toBe(1)
    expect(await lookup(ids.c, ids.support, 'alphatable')).toBe(1)
    expect(await lookup(ids.c, ids.support, 'hiddenword')).toBe(0)
    await scope(q)
    await control()
    await grant(q, { ...target, workspace: ids.support }, ids.c, 'read', false)
    expect(await lookup(ids.c, ids.support, 'alphatable')).toBe(0)
    await scope(q)
    await control()
    await refresh(q, target, clock.now(), undefined, true)
    missing = true
    clock.advance(2000)
    expect(await runNext(tx, env)).toBe('forbidden')
    expect(await lookup(ids.a, ids.payments, 'hiddenword')).toBe(0)
    await scope(q)
    const { native_version } = (
      await q.query<{ native_version: string }>(
        'select native_version from lake.resource_versions where source_id=$1 and valid_to is null',
        [source_id],
      )
    ).rows[0]
    config.confirmedDeletes = [
      {
        source: source_id,
        epoch: '1',
        externalId: 'sys_db_object/' + sys,
        nativeVersion: native_version,
        proof: 'approved-delete-01',
      },
    ]
    await control()
    await q.query("update lake.streams set stage='queued',attempt=0 where source_id=$1 and stage='failed'", [
      source_id,
    ])
    clock.advance(10000)
    expect(await runNext(tx, env)).toBe('complete')
    await scope(q)
    expect(
      (
        await q.query('select 1 from lake.resources where source_id=$1 and retired_at is not null', [
          source_id,
        ])
      ).rows,
    ).toHaveLength(1)
    await control()
    await refresh(q, target, clock.now(), undefined, true)
    unauthorized = true
    clock.advance(2000)
    expect(await runNext(tx, env)).toBe('auth')
    await scope(q)
    expect(
      (await q.query('select state from lake.connections where connection_id=$1', [connection_id])).rows[0]
        .state,
    ).toBe('failed')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
it('G3.5 separates dictionary references and scripts and rejects fields outside the profile', async () => {
  const { profile, relation } = await import('../../src/connectors/servicenow/adapter.ts')
  const { normalizeBatch } = await import('../../src/resources/normalize.ts')
  for (const partition of ['sys_dictionary', 'sys_script']) {
    const isField = partition === 'sys_dictionary'
    const fields = [
      'sys_id',
      'sys_updated_on',
      'name',
      ...(isField ? ['element', 'reference'] : ['collection', 'script']),
    ]
    const i = { ...instance, rules: [{ ...rule, partition, fields, allowCode: true }] }
    const t = target({
      tenantId: i.tenant,
      connectionId: i.connection,
      configVersion: '1',
      accessDomainId: i.domain,
      partition,
      fields,
      filterVersion: 'none',
    })
    const { connector } = adapter(
      i,
      async () => ({
        count: 1,
        result: [
          {
            sys_id: sys,
            sys_updated_on: '2025-01-01 00:00:00',
            name: 'demo',
            collection: 'table',
            element: 'element',
            reference: 'parent',
            script: 'return true;',
            extra: 'excluded',
          },
        ],
      }),
      'v1',
    )
    const window = await connector.begin(t, 'initial')
    const p = await connector.scan(t, { mode: 'initial', window })
    const normalized = normalizeBatch(p.rows, profile(i, t, Date.now()))
    expect(normalized.faults).toEqual([])
    expect(normalized.changes[0].objectFields).toEqual(isField ? [] : ['script'])
    expect(JSON.stringify(normalized)).not.toContain('excluded')
    expect(relation(partition, isField ? 'reference' : 'collection')).toBe(isField ? 'references' : 'runs_on')
    await expect(connector.begin({ ...t, fields: [...fields, 'extra'] }, 'initial')).rejects.toThrow()
  }
})
