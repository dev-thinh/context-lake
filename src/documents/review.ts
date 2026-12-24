import { randomUUID } from 'node:crypto'
import type { Transaction } from '../sync/scan.ts'
import { digest } from '../resources/normalize.ts'
import { ensure, uuid, liveMember, type Context } from '../http/manageCommon.ts'
import type { Reply } from '../http/idempotency.ts'
import { audit } from '../telemetry/audit.ts'
import { readBlob } from '../storage/objects.ts'
import { publicationStore } from '../storage/s3.ts'
import { registerSource } from '../sources/registry.ts'
import { publish } from '../publish/commit.ts'
import { reserve, settle } from '../usage/ledger.ts'
import { clean } from './parse.ts'
import { documentItems, selection } from './manifest.ts'

type Section = { section_id: string; body: string }
type Review = {
  tenant_id: string
  submission_id: string
  document_id: string
  workspace_id: string
  version: string
  state: string
  owner_id: string
  reviewer: string
  sections: Section[]
  fingerprint: string
  bytes: string
  etag: string
  source_id: string | null
}
const stamp = (version: string, sections: Section[]) =>
  digest([version, sections.map((s) => [s.section_id, s.body])])
const excerpt = (sections: Section[]) => sections.map((s) => s.body).join('\n\n')
const status = (r: Review, actor: string) => ({
  submission_id: r.submission_id,
  workspace_id: r.workspace_id,
  state: r.state,
  version: String(r.version),
  ...(r.owner_id === actor ? { document_id: r.document_id } : {}),
  ...(r.source_id ? { source_id: r.source_id } : {}),
  bytes: Number(r.bytes),
})
export async function review(ctx: Context, root = process.env.OBJECT_ROOT!): Promise<Reply> {
  const { group, db, id, actor, action, body, match, q, page } = ctx
  const me = actor.actorId
  if (group === 'documents') {
    const doc = (
      await db.query<{ revision: string; source_id: string }>(
        'select revision::text,source_id from lake.documents where document_id=$1 and not deleted and revision>0 for update',
        [uuid(id)],
      )
    ).rows[0]
    ensure(doc, 'NOT_FOUND')
    const selected = body.section_ids as string[] | undefined
    if (action === 'submissions') {
      ensure(doc.revision === body.version, 'VERSION_CONFLICT')
      ensure(selected?.length && new Set(selected).size === selected.length)
      ensure(
        (
          await db.query(
            `select from lake.memberships m join lake.workspaces using(tenant_id,workspace_id)
        where workspace_id=$1 and not personal and ${liveMember}`,
            [uuid(body.workspace_id)],
          )
        ).rows.length,
        'FORBIDDEN',
      )
    }
    const { rows } = await db.query<Section>(
      'select section_id,body from lake.sections($1) where ($2::uuid[] is null or section_id=any($2))',
      [id, selected],
    )
    for (const row of rows) {
      if (typeof row.body !== 'string')
        row.body = (
          await readBlob(db, root, {
            workspace: id,
            source: doc.source_id,
            epoch: '1',
            resource: row.section_id,
            revision: doc.revision,
            field: 'body',
          })
        ).toString('utf8')
      clean(row.body)
    }
    if (action === 'sections') return { data: page(rows), etag: doc.revision }
    ensure(rows.length === selected?.length, 'NOT_FOUND')
    const saved = (
      await db.query<Review>(
        `insert into lake.submissions
      (tenant_id,owner_id,document_id,version,workspace_id,sections,fingerprint,bytes)
      values($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
        [
          actor.tenantId,
          me,
          id,
          doc.revision,
          body.workspace_id,
          JSON.stringify(rows),
          stamp(doc.revision, rows),
          Buffer.byteLength(excerpt(rows)),
        ],
      )
    ).rows[0]
    return { data: status(saved, me), etag: saved.etag }
  }
  if (!id) {
    const { rows } = await db.query<Review>(
      `select submission_id,workspace_id,owner_id,document_id,version::text,state,source_id,bytes
      from lake.submissions where ($1::uuid is null or workspace_id=$1) order by created_at desc,submission_id`,
      [q.get('workspace_id')],
    )
    return { data: page(rows.map((r) => status(r, me))) }
  }
  const r = (
    await db.query<Review>(
      'select *,version::text from lake.submissions where submission_id=$1' + (action ? ' for update' : ''),
      [uuid(id)],
    )
  ).rows[0]
  ensure(r, 'NOT_FOUND')
  if (!action) return { data: status(r, me), etag: r.etag }
  ensure(r.state === 'pending' && stamp(r.version, r.sections) === r.fingerprint, 'VERSION_CONFLICT')
  const text = excerpt(r.sections)
  clean(text)
  if (action === 'preview') {
    await audit(db, r.etag, 'preview')
    return {
      etag: r.etag,
      data: {
        submission_id: id,
        version: r.version,
        excerpt: text,
        complete: true,
        scope_description: r.sections.length + ' phần · ' + r.bytes + ' byte',
      },
    }
  }
  ensure(me !== r.owner_id, 'FORBIDDEN')
  match(r.etag)
  const approve = body.decision === 'approve'
  ensure(String(body.reason).trim())
  if (approve) {
    ensure(
      (
        await db.query(
          "select from lake.audit where actor_id=$1 and target_id=$2 and operation='preview' and created_at>clock_timestamp()-interval '15 minutes'",
          [me, r.etag],
        )
      ).rows.length,
      'FORBIDDEN',
    )
    await reserve(db, {
      key: 'share:' + id,
      unit: 'publish_bytes',
      amount: Number(r.bytes),
      workspace: r.workspace_id,
      input: r.fingerprint,
    })
  }
  await db.query(
    'update lake.submissions set reviewer=$2,reason=$3,state=$4,etag=gen_random_uuid() where submission_id=$1',
    [id, me, body.reason, approve ? 'queued' : 'rejected'],
  )
  await audit(db, id, approve ? 'approve' : 'reject')
  return { data: { operation_id: id } }
}

export async function processShare(tx: Transaction, root: string) {
  return tx(async (db) => {
    const r = (
      await db.query<Review>(`select *,version::text from lake.submissions where state='queued'
      order by created_at limit 1 for update skip locked`)
    ).rows[0]
    if (!r) return
    const { rows } = await db.query<{ principal_id: string; role_name: string }>(
      `select principal_id,role_name from lake.memberships
      join lake.principals using(tenant_id,principal_id) where workspace_id=$1 and not locked and kind='user'
      and (expires_at is null or expires_at>clock_timestamp())`,
      [r.workspace_id],
    )
    const doc = await db.query(
      'select from lake.documents where document_id=$1 and owner_id=$2 and revision=$3 and not deleted',
      [r.document_id, r.owner_id, r.version],
    )
    let source: string | null = null
    if (
      doc.rows.length &&
      rows.some((m) => m.principal_id === r.owner_id) &&
      rows.some((m) => m.principal_id === r.reviewer && m.role_name === 'manager') &&
      stamp(r.version, r.sections) === r.fingerprint
    ) {
      clean(excerpt(r.sections))
      source = await registerSource(db, {
        provider: 'file',
        name: 'Tài liệu nhóm · ' + r.submission_id.slice(0, 8),
        workspaceId: r.workspace_id,
        containerId: r.submission_id,
        permissionDomain: r.workspace_id,
        selection,
      })
      await db.query("update lake.sources set status='active' where source_id=$1", [source])
      const readers = rows.map((m) => m.principal_id)
      await db.query(
        `insert into lake.source_grants(tenant_id,workspace_id,source_id,principal_id)
        select $1,$2,$3,unnest($4::uuid[])`,
        [r.tenant_id, r.workspace_id, source, readers],
      )
      const items = documentItems(
        r.sections.map(({ body }, i) => ({
          id: randomUUID(),
          body,
          heading: 'Phần ' + (i + 1),
          line: i + 1,
          end: i + 1,
          pointer: '',
          links: [],
        })),
        [],
        r.owner_id,
      )
      for (const item of items)
        if (item.policy?.state === 'verified') {
          item.policy = {
            ...item.policy,
            readers: Object.fromEntries(readers.map((id) => [id, selection[0].fields])),
          }
        }
      await publish(
        db,
        { sourceId: source, epoch: '1' },
        '0',
        r.submission_id,
        items,
        publicationStore(db, root),
      )
    }
    await settle(db, 'share:' + r.submission_id, source ? Number(r.bytes) : 0)
    await db.query(
      'update lake.submissions set state=$2,source_id=$3,etag=gen_random_uuid() where submission_id=$1',
      [r.submission_id, source ? 'published' : 'stale', source],
    )
    return r.submission_id
  })
}
