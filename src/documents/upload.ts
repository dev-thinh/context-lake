import { reserve, settle } from '../usage/ledger.ts'
import { publicationStore } from '../storage/s3.ts'
import { randomUUID } from 'node:crypto'
import { open, unlink } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { check, hash } from '../connections/manage.ts'
import type { Sql } from '../db/transaction.ts'
import type { Transaction } from '../sync/scan.ts'
import { privateStore } from '../storage/local.ts'
import { contentDigest } from '../storage/contract.ts'
import { registerSource } from '../sources/registry.ts'
import { publish } from '../publish/commit.ts'
import { clean, extension, isolated, limit } from './parse.ts'
import { selection, documentItems } from './manifest.ts'

type Payload = { name: string; title: string; bytes: Buffer }
type Request = { key: string; doc?: string; match?: string; remove?: boolean; size: number }
type Job = {
  tenant_id: string
  owner_id: string
  document_id: string
  operation_id: string
  filename: string
  title: string
  bytes: string
  deleting: boolean
  source_id: string | null
  fingerprint: string
  base_revision: string
  revision: string
}
const fingerprint = (p: Payload) => hash([p.name, p.title, contentDigest(p.bytes)])
const path = (root: string, id: string) => join(root, 'pending-' + id)
export async function discard(root: string, id: string) {
  check(/^[a-f0-9-]{36}$/.test(id))
  try {
    await unlink(path(root, id))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}
// Admission is serialized per owner until the quarantine file and reservation commit together.
export async function admit(
  db: Sql,
  root: string,
  r: Request,
  receive: () => Promise<Payload>,
  quota = limit,
) {
  check(
    typeof r.key === 'string' &&
      r.key.trim() &&
      r.key.length <= 160 &&
      Number.isSafeInteger(r.size) &&
      r.size >= 0 &&
      r.size <= limit + 65536,
  )
  check(!r.remove || r.doc)
  const { tenant, owner } = (
    await db.query<{ tenant: string; owner: string }>(
      `select tenant_id as tenant,principal_id as owner from lake.principals where principal_id=current_setting('lake.actor_id')::uuid and not locked`,
    )
  ).rows[0]
  await db.query('select pg_advisory_xact_lock(hashtextextended($1,93))', [tenant + owner])
  const old = (
    await db.query('select document_id,operation_id,fingerprint from lake.uploads where request_key=$1', [
      r.key,
    ])
  ).rows[0]
  const document_id = r.doc ?? randomUUID(),
    operation_id = randomUUID()
  const doc =
    r.doc && !old
      ? (
          await db.query('select * from lake.documents where document_id=$1 and not deleted for update', [
            r.doc,
          ])
        ).rows[0]
      : undefined
  if (r.doc && !old) {
    if (!doc) throw Error('NOT_FOUND')
    if (String(doc.revision) !== r.match) throw Error('VERSION_CONFLICT')
  }
  const used = (
    await db.query(`select (select coalesce(sum(bytes),0) from lake.documents where not deleted) used,
 (select count(*) from lake.documents where not deleted and revision>0) files,
 coalesce(sum(bytes),0) pending,count(*) jobs from lake.uploads where state='queued' and not deleting`)
  ).rows[0]
  const free = quota - Number(used.used) - Number(used.pending)
  if (
    !old &&
    !r.remove &&
    (Number(used.jobs) >= 8 ||
      (!r.doc && Number(used.files) + Number(used.jobs) >= 100) ||
      r.size > free + 65536)
  )
    throw Error('QUOTA_EXCEEDED')
  if (!old && !r.remove) {
    await reserve(db, {
      key: 'upload:' + operation_id,
      actor: owner,
      unit: 'upload_bytes',
      amount: r.size,
      input: hash([owner, r.key]),
    })
  }
  const payload = r.remove ? { name: '', title: '', bytes: Buffer.alloc(0) } : await receive()
  const { name, title, bytes } = payload
  if (!r.remove) {
    extension(name)
    clean(title)
    check(
      title.trim() &&
        title.length <= 160 &&
        bytes.length > 0 &&
        bytes.length <= limit &&
        bytes.length <= r.size,
    )
  }
  const stamp = hash([r.doc ?? null, r.match ?? null, !!r.remove, fingerprint(payload)])
  if (old) {
    if (old.fingerprint !== stamp) throw Error('IDEMPOTENCY_CONFLICT')
    return { document_id: String(old.document_id), operation_id: String(old.operation_id) }
  }
  if (!r.remove && bytes.length > free) throw Error('QUOTA_EXCEEDED')
  if (!r.remove) await settle(db, 'upload:' + operation_id, bytes.length)
  if (!r.doc) {
    await db.query("insert into lake.workspaces(tenant_id,workspace_id,name) values($1,$2,'Personal')", [
      tenant,
      document_id,
    ])
    await db.query('insert into lake.memberships(tenant_id,workspace_id,principal_id) values($1,$2,$3)', [
      tenant,
      document_id,
      owner,
    ])
    await db.query('insert into lake.documents(tenant_id,document_id,owner_id,title) values($1,$2,$3,$4)', [
      tenant,
      document_id,
      owner,
      title,
    ])
  }
  if (r.remove) {
    await db.query("update lake.uploads set state='cancelled' where document_id=$1 and state='queued'", [
      document_id,
    ])
    await db.query('update lake.documents set deleted=true where document_id=$1', [document_id])
    await db.query('delete from lake.source_grants where source_id=$1', [doc!.source_id])
    await db.query('update lake.tenants set authz_version=authz_version+1')
  }
  await db.query(
    `insert into lake.uploads(tenant_id,operation_id,document_id,owner_id,request_key,fingerprint,base_revision,filename,title,bytes,deleting)
 values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      tenant,
      operation_id,
      document_id,
      owner,
      r.key,
      stamp,
      r.match ?? 0,
      name,
      title,
      bytes.length,
      !!r.remove,
    ],
  )
  if (!r.remove) {
    await privateStore(root)
    const tmp = await open(path(root, operation_id), 'wx', 0o600)
    try {
      await tmp.writeFile(bytes)
      await tmp.sync()
    } catch {
      await discard(root, operation_id)
      throw Error('upload_failed')
    } finally {
      await tmp.close()
    }
  }
  return { document_id, operation_id }
}

async function readPending(root: string, j: Job) {
  await privateStore(root)
  const f = await open(
    path(root, j.operation_id),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = await f.stat()
    check(stat.isFile() && stat.size === Number(j.bytes) && stat.size <= limit)
    const bytes = await f.readFile()
    const fp = fingerprint({ name: j.filename, title: j.title, bytes })
    const replacing = Number(j.base_revision) > 0
    check(
      hash([replacing ? j.document_id : null, replacing ? String(j.base_revision) : null, false, fp]) ===
        j.fingerprint,
    )
    return await isolated(bytes, j.filename)
  } finally {
    await f.close()
  }
}
async function commitJob(db: Sql, j: Job, root: string) {
  check(String(j.base_revision) === String(j.revision))
  const doc = j.document_id
  if (!j.source_id && j.deleting) return
  const sections = j.deleting ? [] : await readPending(root, j)
  const sourceId =
    j.source_id ??
    (await registerSource(db, {
      provider: 'file',
      name: 'Private file',
      workspaceId: doc,
      containerId: doc,
      permissionDomain: doc,
      selection,
    }))
  if (!j.source_id) {
    await db.query("update lake.sources set status='active' where source_id=$1", [sourceId])
    await db.query(
      'insert into lake.source_grants(tenant_id,workspace_id,source_id,principal_id) values($1,$2,$3,$4)',
      [j.tenant_id, doc, sourceId, j.owner_id],
    )
  }
  const old = (
    await db.query<{ external_id: string }>(
      'select external_id from lake.resources where source_id=$1 and epoch=1 and retired_at is null',
      [sourceId],
    )
  ).rows.map((r) => r.external_id)
  const items = documentItems(sections, old, j.owner_id)
  const revision = await publish(
    db,
    { sourceId, epoch: '1' },
    String(j.revision),
    j.operation_id,
    items,
    publicationStore(db, root),
  )
  await db.query(
    'update lake.documents set source_id=$2,revision=$3,bytes=$4,title=$5,filename=$6 where document_id=$1',
    [doc, sourceId, revision, j.bytes, j.title, j.filename.normalize('NFC')],
  )
  if (j.deleting) await db.query("update lake.sources set status='retired' where source_id=$1", [sourceId])
}
export async function processFile(tx: Transaction, root: string, deleting?: boolean) {
  const done = await tx(async (db) => {
    const j = (
      await db.query<Job>(
        `select u.*,d.revision,d.source_id from lake.uploads u join lake.documents d using(tenant_id,document_id,owner_id)
 join lake.principals p on p.tenant_id=d.tenant_id and p.principal_id=d.owner_id
 where u.state='queued' and ($1::boolean is null or u.deleting=$1) and (u.deleting or (not d.deleted and not p.locked)) order by u.deleting desc,u.created_at limit 1 for update of d,u skip locked`,
        [deleting],
      )
    ).rows[0]
    if (!j) return
    const cancelled = j.deleting
      ? (
          await db.query<{ operation_id: string }>(
            "select operation_id from lake.uploads where document_id=$1 and state='cancelled'",
            [j.document_id],
          )
        ).rows
      : []
    await db.query('savepoint publishing')
    let state = 'complete'
    try {
      await commitJob(db, j, root)
    } catch (e) {
      await db.query('rollback to publishing')
      const code = (e as NodeJS.ErrnoException).code
      if (j.deleting || (code && code !== 'ENOENT')) throw e
      state = 'failed'
    }
    await db.query('update lake.uploads set state=$2 where operation_id=$1', [j.operation_id, state])
    return { id: j.operation_id, state, cancelled }
  })
  if (done) {
    await discard(root, done.id)
    for (const old of done.cancelled) await discard(root, old.operation_id)
  }
  return done
}
