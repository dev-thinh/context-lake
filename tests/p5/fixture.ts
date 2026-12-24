import { randomUUID } from 'node:crypto'
import type { Sql } from '../../src/db/transaction.ts'
import type { Transaction } from '../../src/sync/scan.ts'
import { registerSource } from '../../src/sources/registry.ts'
import { normalizeBatch } from '../../src/resources/normalize.ts'
import { publish, head } from '../../src/publish/commit.ts'
import { contentDigest } from '../../src/storage/contract.ts'
import { ids, local, seed, scope } from '../fixtures/payments.ts'
import { deletion, profile, upsert } from '../fixtures/resource-pages.ts'

export async function fixture(q: Sql, readers = 2) {
  await seed(q)
  const actors = [ids.a, ids.b].slice(0, readers)
  await q.query('reset role')
  for (let i = 2; i < readers; i++) {
    const id = randomUUID()
    actors.push(id)
    await q.query("insert into lake.principals values ($1,$2,'fixture',$2::uuid::text)", [ids.t1, id])
    await q.query('insert into lake.memberships values ($1,$2,$3)', [ids.t1, ids.payments, id])
  }
  const tx: Transaction = async (fn) => {
    await scope(q)
    return fn(q)
  }
  const create = async (owners = actors) => {
    const sourceId = await tx((db) =>
      registerSource(db, {
        ...local,
        containerId: randomUUID(),
        selection: [{ partition: 'incident', fields: ['title', 'script'] }],
      }),
    )
    const s = { sourceId, epoch: '1' }
    await q.query('reset role')
    await q.query("update lake.sources set status='active' where source_id=$1", [sourceId])
    for (const actor of owners)
      await q.query('insert into lake.source_grants values ($1,$2,$3,$4)', [
        ids.t1,
        ids.payments,
        sourceId,
        actor,
      ])
    await scope(q)
    const write = (rows: Array<{ id: string; title?: string; script?: string }>) =>
      tx(async (db) => {
        const batch = normalizeBatch(
          rows.map(({ id, title, script }) =>
            title === undefined
              ? deletion(id)
              : { ...upsert(id, title), fields: script === undefined ? { title } : { title, script } },
          ),
          profile,
        )
        if (batch.faults.length) throw Error('fixture_failed')
        const items = batch.changes.map((change) => ({
          change,
          policy: {
            state: 'verified' as const,
            validUntil: '2099-01-01T00:00:00Z',
            readers: Object.fromEntries(
              owners.map((actor) => [actor, actor === ids.a ? ['title', 'script'] : ['title']]),
            ),
          },
        }))
        return publish(db, s, await head(db, s), randomUUID(), items, {
          async put(_, bytes) {
            return contentDigest(bytes)
          },
          async get() {
            throw Error('unexpected_read')
          },
        })
      })
    return { s, write }
  }
  return { ...(await create()), create, tx, actors }
}
