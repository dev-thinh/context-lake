import { expect, it } from 'vitest'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { localStore } from '../../src/storage/local.ts'
import { normalizeBatch } from '../../src/resources/normalize.ts'
import type { Field } from '../../src/resources/validate.ts'
import { profile, upsert } from '../fixtures/resource-pages.ts'

it('enforces storage policy after normalization and rejects excluded or unverified fields', () => {
  const plan = (spec: Field) =>
    normalizeBatch([upsert()], {
      ...profile,
      fields: { ...profile.fields, script: spec },
    }).changes[0]?.objectFields
  expect(plan({ type: 'code', storage: 'object' })).toEqual(['script'])
  expect(plan({ type: 'code', storage: 'inline', maxInlineBytes: 1 })).toBeUndefined()
  expect(plan({ type: 'code', storage: 'exclude' })).toBeUndefined()
  expect(plan({ type: 'code', storage: 'reference' })).toBeUndefined()
  expect(plan({ type: 'code', storage: 'reference', verifyReference: () => true })).toEqual([])
  expect(plan({ type: 'code', storage: 'auto', maxInlineBytes: 3 })).toEqual(['script'])
  expect(plan({ type: 'code', storage: 'object', alias: true })).toBeUndefined()
})

it('atomically reuses scoped objects and fails closed on corruption', async () => {
  const root = await mkdtemp('/tmp/lake-race-')
  try {
    const store = localStore(root)
    const scope = { tenant: randomUUID(), source: randomUUID(), epoch: '1' }
    const bytes = Buffer.from('value')
    const [a, b] = await Promise.all([store.put(scope, bytes), store.put(scope, bytes)])
    expect(a).toBe(b)
    const files = await readdir(root)
    expect(files).toHaveLength(1)
    await expect(store.get({ ...scope, epoch: '2' }, a)).rejects.toThrow()
    await store.put({ ...scope, tenant: randomUUID() }, bytes)
    expect(await readdir(root)).toHaveLength(2)
    await writeFile(root + '/' + files[0], 'broken')
    await expect(store.get(scope, a)).rejects.toThrow('corrupt_object')
    await expect(store.put(scope, bytes)).rejects.toThrow('corrupt_object')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
