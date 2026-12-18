import { describe, expect, it } from 'vitest'
import { selectorKey } from '../../src/sources/identity.js'
import { registerSource } from '../../src/sources/registry.js'
import { database, ids, scope, external, local, connection, seed } from '../fixtures/payments.js'

describe('source identity', () => {
  const db = database()
  it('canonicalizes selections without collapsing case, filters or leading zeroes', () => {
    const first = { partition: '01', fields: ['A', 'b'] }
    const second = { partition: '02', fields: ['id'] }
    const key = selectorKey([first, second])
    expect(selectorKey([second, { ...first, fields: ['b', 'A'] }])).toBe(key)
    for (const delta of [{ fields: ['a', 'b'] }, { filterId: 'active' }, { partition: '1' }])
      expect(selectorKey([{ ...first, ...delta }, second])).not.toBe(key)
    for (const bad of [[], [first, first], [{ ...first, fields: ['*'] }], [{ ...first, fields: ['a', 'a'] }]])
      expect(() => selectorKey(bad)).toThrow()
  })

  it('keeps DG0 empty and scopes same names and keys by tenant', async () => {
    const q = db()
    expect((await q.query('select * from lake.sources')).rows).toHaveLength(0)
    await seed(q)
    const a = await registerSource(q, local)
    expect(await registerSource(q, { ...local, name: 'rename' })).toEqual(a)
    expect((await q.query('select * from lake.source_connections')).rows).toHaveLength(0)
    await scope(q, ids.t2, ids.d)
    expect((await q.query('select * from lake.sources')).rows).toHaveLength(0)
    expect(await registerSource(q, local)).not.toEqual(a)
  })

  it('reuses an approved source across verified connections and mounted workspaces only', async () => {
    const q = db()
    await seed(q)
    const source = await registerSource(q, external)
    await connection(q, ids.cn2)
    const other = { ...external, connectionId: ids.cn2, workspaceId: ids.support }
    expect(await registerSource(q, other)).toEqual(source)
    expect((await q.query('select * from lake.workspace_sources')).rows).toHaveLength(2)
    expect((await q.query('select * from lake.source_connections')).rows).toHaveLength(2)
    await q.query('reset role')
    await q.query(
      "update lake.connections set config_version=2,secret_ref='vault://fixture/v2' where connection_id=$1",
      [ids.cn],
    )
    await scope(q)
    await expect(registerSource(q, external)).rejects.toThrow('connection_unverified')
    await q.query('reset role')
    await q.query('update lake.connections set verified_version=2 where connection_id=$1', [ids.cn])
    await scope(q)
    expect(await registerSource(q, { ...external, configVersion: '2' })).toEqual(source)
    await connection(q, ids.cn3, ids.domain2)
    await expect(registerSource(q, { ...external, connectionId: ids.cn3 })).rejects.toThrow(
      'connection_unverified',
    )
    expect(
      await registerSource(q, { ...external, connectionId: ids.cn3, permissionDomain: ids.domain2 }),
    ).not.toEqual(source)
    await expect(registerSource(q, { ...external, containerId: 'TEST' })).rejects.toThrow(
      'connection_unverified',
    )
    await expect(registerSource(q, { ...local, connectionId: ids.cn })).rejects.toThrow()
    await expect(registerSource(q, { ...external, connectionId: undefined })).rejects.toThrow()
  })
})
