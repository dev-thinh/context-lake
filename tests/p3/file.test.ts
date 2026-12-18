import { it, expect, afterEach } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { database, seed, ids, scope } from '../fixtures/payments.ts'
import { isolated } from '../../src/documents/parse.ts'
import { documentItems } from '../../src/documents/manifest.ts'
import { admit, processFile } from '../../src/documents/upload.ts'
import { relay } from '../../src/publish/commit.ts'
import type { Transaction } from '../../src/sync/scan.ts'
const db = database()
let root = ''
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})
async function setup() {
  const q = db()
  await seed(q)
  root = await mkdtemp('/tmp/document-')
  const control = async (actor = ids.a) => {
    await scope(q, ids.t1, actor)
    await q.query('set local role lake_control')
  }
  const tx: Transaction = async (fn) => {
    await scope(q)
    return fn(q)
  }
  const add = async (key: string, text: string, doc?: string, match?: string, remove = false) => {
    await control()
    const bytes = Buffer.from(text)
    return admit(q, root, { key, doc, match, remove, size: bytes.length }, async () => ({
      name: 'test.md',
      title: 'doc',
      bytes,
    }))
  }
  const lookup = async (doc: string, word: string, actor = ids.a) => {
    await control(actor)
    return (
      await q.query(
        'select * from lake.lexical($1,(select source_id from lake.documents where document_id=$1),$2)',
        [doc, word],
      )
    ).rows
  }
  return { add, lookup, q, tx, control, run: () => processFile(tx, root) }
}
it('G3.1 private replacement, failed parse, stale cancellation and deletion', async () => {
  const f = await setup()
  const a = await f.add('one', '# Test\nuniquezebra')
  const id = a.document_id
  expect(await f.add('one', '# Test\nuniquezebra')).toEqual(a)
  await expect(f.add('one', 'other')).rejects.toThrow()
  expect((await f.run())?.state).toBe('complete')
  expect(await f.lookup(id, 'uniquezebra')).toHaveLength(1)
  expect(await f.lookup(id, 'uniquezebra', ids.b)).toHaveLength(0)
  expect((await f.q.query('select * from lake.uploads')).rows).toHaveLength(0)
  await f.add('bad', 'password=example', id, '1')
  expect((await f.run())?.state).toBe('failed')
  expect(await f.lookup(id, 'uniquezebra')).toHaveLength(1)
  await f.add('two', 'otherterm', id, '1')
  expect((await f.run())?.state).toBe('complete')
  expect(await f.lookup(id, 'uniquezebra')).toHaveLength(0)
  expect(await f.lookup(id, 'otherterm')).toHaveLength(1)
  await f.add('late', 'late', id, '2')
  await f.add('del', '', id, '2', true)
  expect(await f.lookup(id, 'otherterm')).toHaveLength(0)
  expect((await f.run())?.state).toBe('complete')
  expect(await f.run()).toBeUndefined()
  expect((await f.q.query('select from lake.resources where retired_at is null')).rows).toHaveLength(0)
})
it('G3.2 stable sections and graph references separate content and relationships', async () => {
  const paragraphs = Array.from({ length: 100 }, (_, i) => 'p' + i)
  const parse = (text: string) => isolated(Buffer.from(text), 'a.md')
  const first = await parse(paragraphs.join('\n\n'))
  const next = await parse(
    paragraphs
      .reverse()
      .map((s, i) => (i < 3 ? 'changed' + i : s))
      .join('\n\n'),
  )
  expect(next.filter((s) => !first.some((f) => f.id === s.id))).toHaveLength(3)
  const graph = async (target: string) =>
    documentItems(
      await isolated(
        Buffer.from(JSON.stringify({ nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ source: 'a', target }] })),
        'a.json',
      ),
      [],
      ids.a,
    )[0].change.hashes
  const a = await graph('b'),
    b = await graph('missing')
  expect(a.links).not.toBe(b.links)
  expect(a.input).toBe(b.input)
  await expect(isolated(Buffer.from('[{"id":1},{"id":1}]'), 'a.json')).rejects.toThrow()
  await expect(isolated(Buffer.from('a'), '../fake.md')).rejects.toThrow()
})
it('G3.3 replays outbox by revision after rollback', async () => {
  const f = await setup()
  await f.add('a', 'text')
  await f.run()
  const sent: string[] = []
  const send = async (id: string) => {
    sent.push(id)
  }
  await f.q.query('savepoint relay')
  expect(await relay(f.q, send)).toBe(true)
  await f.q.query('rollback to relay')
  expect(await relay(f.q, send)).toBe(true)
  expect(sent[1]).toBe(sent[0])
  expect(await relay(f.q, send)).toBe(false)
})
it('G3.2 reserves real upload bytes before a second six MiB payload', async () => {
  const f = await setup()
  const payload = 'x'.repeat(6 * 1024 * 1024)
  await f.add('a', payload)
  await expect(f.add('b', payload)).rejects.toThrow()
})

it('G3.1 retention holds block both detachment and physical collection', async () => {
  const f = await setup()
  const { retireObjects, collectObject } = await import('../../src/storage/collect.ts')
  const { readdir } = await import('node:fs/promises')
  const a = await f.add('big', 'alpha '.repeat(1024))
  expect((await f.run())?.state).toBe('complete')
  expect(await readdir(root)).toHaveLength(1)
  await f.add('remove', '', a.document_id, '1', true)
  expect((await f.run())?.state).toBe('complete')
  expect(await retireObjects(f.q)).toBe(0)
  await f.q.query('reset role')
  await f.q.query("update lake.documents set held=false,purge_after=now()-interval '1 day'")
  expect(await f.tx(retireObjects)).toBe(1)
  expect(await collectObject(f.q, root)).toBe(false)
  await f.q.query("update lake.object_gc set ready_at=now()-interval '1 day'")
  expect(await collectObject(f.q, root)).toBe(true)
  expect(await readdir(root)).toHaveLength(0)
})
it('G3.3 commits declared links and handles rollback before acknowledging a job', async () => {
  const f = await setup()
  await f.control()
  const bytes = Buffer.from(
    JSON.stringify({
      nodes: [{ id: 'node-a' }, { id: 'node-b' }],
      edges: [{ source: 'node-a', target: 'node-b', type: 'mentions' }],
    }),
  )
  await admit(f.q, root, { size: bytes.length, key: 'graph' }, async () => ({
    name: 'graph.json',
    title: 'Graph',
    bytes,
  }))
  const { publish } = await import('../../src/publish/commit.ts')
  const { localStore } = await import('../../src/storage/local.ts')
  expect((await f.run())?.state).toBe('complete')
  expect((await f.q.query('select relation,locator from lake.declarations')).rows).toEqual([
    { relation: 'mentions', locator: '/edges/0' },
  ])
  const j = (await f.q.query('select source_id,op from lake.outbox')).rows[0]
  const ref = { sourceId: String(j.source_id), epoch: '1' }
  expect(await publish(f.q, ref, '0', String(j.op), [], localStore(root))).toBe('1')
  await expect(publish(f.q, ref, '0', 'stale', [], localStore(root))).rejects.toThrow()
  await f.q.query('savepoint before_new')
  await publish(f.q, ref, '1', 'new', [], localStore(root))
  await f.q.query('rollback to before_new')
  expect((await f.q.query('select from lake.publications')).rows).toHaveLength(1)
})

it('G3.3 pins an encrypted S3 generation, reuses it and rejects unversioned writes', async () => {
  const f = await setup()
  await f.add('storage', 'small')
  expect((await f.run())?.state).toBe('complete')
  const { publicationStore } = await import('../../src/storage/s3.ts')
  const { PutObjectCommand, GetObjectCommand } = await import('@aws-sdk/client-s3')
  const id = String((await f.q.query('select source_id from lake.heads')).rows[0].source_id)
  const s = { tenant: ids.t1, source: id, epoch: '1' }
  const bytes = Buffer.from('content')
  let puts = 0
  const client = {
    send: async (cmd: InstanceType<typeof PutObjectCommand> | InstanceType<typeof GetObjectCommand>) => {
      if (cmd instanceof PutObjectCommand) {
        expect(cmd.input.ServerSideEncryption).toBe('AES256')
        expect(cmd.input.IfNoneMatch).toBe('*')
        expect(cmd.input.Key).not.toContain('content')
        return { VersionId: ++puts === 1 ? 'pinned' : 'null' }
      }
      expect(cmd.input.VersionId).toBe('pinned')
      return {
        VersionId: 'pinned',
        ContentLength: bytes.length,
        Body: { transformToByteArray: async () => bytes },
      }
    },
  } as unknown as import('@aws-sdk/client-s3').S3Client
  const store = publicationStore(f.q, root, 'private-test', client)
  const digest = await store.put(s, bytes)
  expect(await store.put(s, bytes)).toBe(digest)
  expect(puts).toBe(1)
  expect(await store.get(s, digest)).toEqual(bytes)
  await expect(store.put(s, Buffer.from('other'))).rejects.toThrow()
})
