import { it, expect } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { database, ids, seed } from '../fixtures/payments.ts'
import { reserve, settle, uncertain, reconcile } from '../../src/usage/ledger.ts'
import { usage } from '../../src/http/usage.ts'
import { context } from '../../src/http/manageCommon.ts'

const db = database()
it('keeps uncertain charges in the original period and settles once', async () => {
  const q = db()
  await seed(q)
  await q.query('reset role')
  await q.query('update lake.principals set administrator=true where principal_id=$1', [ids.a])
  await q.query('set local role lake_control')
  const actor = { tenantId: ids.t1, actorId: ids.a, admin: true }
  const call = (path: string, body?: Record<string, unknown>) =>
    usage(context(q, actor, body ? 'POST' : 'GET', path, body ?? {}, {}))
  await call('/quotas', {
    scope_type: 'principal',
    scope_id: ids.a,
    period: 'day',
    unit: 'tokens',
    limit: 10000,
  })
  const hold = (key: string, amount: number) =>
    reserve(q, { key, unit: 'tokens', amount, actor: ids.a, input: key })
  const balances: object[] = []
  const record = async (step: string) => {
    const state = (await call('/usage?scope_id=' + ids.a)).data as {
      items: { used: number; reserved: number; available: number; warning: boolean }[]
    }
    const { used, reserved, available, warning } = state.items[0]
    balances.push({ step, used, reserved, available, warning })
    return state
  }
  await record('initial')
  await hold('prior', 8500)
  await settle(q, 'prior', 8500)
  await record('prior')
  expect(await hold('one', 1000)).toBe(true)
  await record('reserved')
  expect(await hold('one', 1000)).toBe(false)
  await expect(hold('two', 1000)).rejects.toThrow('QUOTA_EXCEEDED')
  await expect(hold('one', 999)).rejects.toThrow('IDEMPOTENCY_CONFLICT')
  await record('duplicate and rejected')
  await uncertain(q, 'one')
  await expect(settle(q, 'one', 0)).rejects.toThrow('RECONCILIATION_REQUIRED')
  await expect(reconcile(q, 'one', null)).resolves.toBe(false)
  expect(await record('uncertain')).toMatchObject({
    items: [{ used: 8500, reserved: 1000, available: 500, warning: true }],
  })
  await reconcile(q, 'one', 900)
  await settle(q, 'one', 900)
  expect(await record('reconciled')).toMatchObject({ items: [{ used: 9400, reserved: 0, available: 600 }] })
  await hold('next', 600)
  await q.query('reset role')
  await q.query("update lake.usage_holds set started_at=started_at-interval '1 day' where logical_key='next'")
  await q.query('set local role lake_control')
  await settle(q, 'next', 600)
  expect(await record('prior period settled')).toMatchObject({
    items: [{ used: 9400, reserved: 0, available: 600 }],
  })
  await mkdir('artifacts/p7', { recursive: true })
  await writeFile('artifacts/p7/balances.json', JSON.stringify({ unit: 'tokens', balances }, null, 2))
})
