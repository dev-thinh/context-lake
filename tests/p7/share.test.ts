import { it, expect } from 'vitest'
import { database, ids, scope, seed } from '../fixtures/payments.ts'
import { context } from '../../src/http/manageCommon.ts'
import { review, processShare } from '../../src/documents/review.ts'
import { admit, processFile } from '../../src/documents/upload.ts'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Transaction } from '../../src/sync/scan.ts'
const db = database()
it('S1 publishes only selected sections and retains an independent team copy', async () => {
  const q = db()
  await seed(q)
  await q.query('reset role')
  await q.query("update lake.memberships set role_name='manager' where principal_id=$1", [ids.b])
  const tx: Transaction = async (fn) => {
    await scope(q)
    return fn(q)
  }
  const root = await mkdtemp(join(tmpdir(), 's1-'))
  try {
    const as = async (actorId: string) => {
      await scope(q, ids.t1, actorId)
      await q.query('set local role lake_control')
    }
    const call = async (actorId: string, path: string, body?: Record<string, unknown>, etag?: string) => {
      await as(actorId)
      return review(
        context(q, { actorId, tenantId: ids.t1, admin: false }, body ? 'POST' : 'GET', path, body ?? {}, {
          'if-match': etag,
        }),
      )
    }
    await as(ids.a)
    const bytes = Buffer.from(
      Array.from({ length: 20 }, (_, i) => (i === 9 ? 'PUBLIC_TEXT' : 'PRIVATE_A_731_' + i)).join('\n\n'),
    )
    const { document_id } = await admit(q, root, { key: 'one', size: bytes.length }, async () => ({
      name: 'a.md',
      title: 'private',
      bytes,
    }))
    await processFile(tx, root)
    const base = '/documents/' + document_id
    const sections = (await call(ids.a, base + '/sections')).data as {
      items: { section_id: string; body: string }[]
    }
    const section_ids = sections.items.filter((i) => i.body === 'PUBLIC_TEXT').map((i) => i.section_id)
    const first = await call(ids.a, base + '/submissions', {
      workspace_id: ids.payments,
      version: '1',
      section_ids,
    })
    const stale = '/submissions/' + (first.data as { submission_id: string }).submission_id
    const initial = await call(ids.b, stale + '/preview')
    await as(ids.a)
    const next = Buffer.from(bytes.toString().replace('PRIVATE_A_731_0', 'PRIVATE_A_731_CHANGED'))
    await admit(q, root, { key: 'edit', size: next.length, doc: document_id, match: '1' }, async () => ({
      name: 'a.md',
      title: 'private',
      bytes: next,
    }))
    await processFile(tx, root)
    await expect(
      call(ids.b, stale + '/decision', { decision: 'approve', reason: 'stale' }, initial.etag),
    ).rejects.toThrow('VERSION_CONFLICT')
    const request = await call(ids.a, base + '/submissions', {
      workspace_id: ids.payments,
      version: '2',
      section_ids,
    })
    const url = '/submissions/' + (request.data as { submission_id: string }).submission_id
    const preview = await call(ids.b, url + '/preview')
    expect(JSON.stringify(preview)).toContain('PUBLIC_TEXT')
    expect(JSON.stringify(preview)).not.toContain('PRIVATE_A_731')
    const decision = { decision: 'approve', reason: 'Reviewed' }
    await expect(call(ids.a, url + '/decision', decision, preview.etag)).rejects.toThrow()
    await call(ids.b, url + '/decision', decision, preview.etag)
    await processShare(tx, root)
    await as(ids.a)
    await admit(q, root, { key: 'delete', size: 0, doc: document_id, match: '2', remove: true }, async () => {
      throw Error()
    })
    await processFile(tx, root)
    await scope(q, ids.t1, ids.b)
    await q.query('set local role lake_control')
    const result = await q.query(
      `select v.fields from lake.context_items($1,(select jsonb_agg(jsonb_build_object('source_id',source_id,'epoch',1,'published_revision',1)) from lake.source_grants where principal_id=$2))
      cross join lateral lake.read_resource($1,(item->>'source')::uuid,1,(item->>'id')::uuid,1) v`,
      [ids.payments, ids.b],
    )
    expect(result.rows).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain('PRIVATE_A_731')
    expect(JSON.stringify(result.rows)).toContain('PUBLIC_TEXT')
    expect(sections.items).toHaveLength(20)
    expect(section_ids).toHaveLength(1)
    await mkdir('artifacts/p7', { recursive: true })
    await writeFile(
      'artifacts/p7/s1.json',
      JSON.stringify(
        {
          sections: sections.items.length,
          selected: section_ids.length,
          staleRejected: true,
          selfApprovalRejected: true,
          publishedAfterOriginalDeletion: result.rows.length,
          unselectedMarkerVisible: false,
        },
        null,
        2,
      ),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
