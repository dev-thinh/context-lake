import { remoteRead, type Generation } from './s3.ts'
import type { Sql } from '../db/transaction.ts'
import { localStore, readLegacy } from './local.ts'
import { contentDigest, type ObjectStore } from './contract.ts'
export { privateStore } from './local.ts'

// One immutable blob per authorized field. No raw key or listing endpoint.
export async function readBlob(
  db: Sql,
  root: string | ObjectStore,
  ref: {
    workspace: string
    source: string
    epoch: string
    resource: string
    revision: string
    field: string
  },
) {
  try {
    const lookup = async () =>
      (
        await db.query<{
          digest: string
          tenant: string
          version_id: string
          scoped: boolean
          remote: Generation | null
        }>(
          `
      select current_setting('lake.tenant_id')::uuid as tenant,o.version_id,o.digest,
        jsonb_typeof(v.fields->$6::text)='object' as scoped,(select row_to_json(b) from lake.remote_ref($1,$2,$3,$4,$5,$6) b) as remote
      from lake.object_ref($1,$2,$3,$4,$5,$6) o join lake.read_resource($1,$2,$3,$4,$5) v using(version_id)`,
          [ref.workspace, ref.source, ref.epoch, ref.resource, ref.revision, ref.field],
        )
      ).rows[0]
    const row = await lookup()
    if (!row || !/^[a-f0-9]{64}$/.test(row.digest)) throw Error()
    const scope = { tenant: row.tenant, source: ref.source, epoch: ref.epoch }
    const store = typeof root === 'string' ? localStore(root) : root
    const bytes = row.remote
      ? await remoteRead(row.remote, row.digest)
      : !row.scoped && typeof root === 'string'
        ? await readLegacy(root, row.tenant, row.digest)
        : await store.get(scope, row.digest)
    if (contentDigest(bytes) !== row.digest) throw Error('digest_mismatch')
    const current = await lookup()
    if (current?.version_id !== row.version_id || current.digest !== row.digest) throw Error()
    return bytes
  } catch {
    throw Error('forbidden')
  }
}
