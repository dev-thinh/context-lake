import type { IncomingHttpHeaders } from 'node:http'
import type { Sql } from '../db/transaction.ts'
import { context, one, uuid, type Actor, type Row } from './manageCommon.ts'
import { access } from './manageAccess.ts'
import { connections } from './manageConnections.ts'
import { operations } from './manageJobs.ts'
import { sources } from './manageSources.ts'

// The caller has resolved the actor and validated the OpenAPI operation,
// and holds a single tenant-scoped lake_control transaction.
export async function management(
  db: Sql,
  actor: Actor,
  method: string,
  path: string,
  body: Row,
  headers: IncomingHttpHeaders,
): Promise<unknown> {
  const ctx = context(db, actor, method, path, body, headers)
  const { id, group, action, page } = ctx
  if (group === 'documents' && action === 'versions') {
    one(
      (
        await db.query('select from lake.documents where document_id=$1 and not deleted and owner_id=$2', [
          uuid(id),
          actor.actorId,
        ])
      ).rows,
    )
    return page(
      (
        await db.query(
          `select document_id,title,(base_revision+1)::text as version,'personal' as scope,'published' as status
  from lake.uploads where document_id=$1 and owner_id=$2 and state='complete' and not deleting order by base_revision desc`,
          [id, actor.actorId],
        )
      ).rows,
    )
  }
  if (
    ![
      'workspaces',
      'grants',
      'graph-mappings',
      'audit',
      'principals',
      'connections',
      'discoveries',
      'sources',
      'operations',
      'connectors',
      'access-domains',
    ].includes(group) ||
    (group === 'principals' && method !== 'GET') ||
    action === 'events'
  )
    return undefined
  if (id) uuid(id)
  if (method !== 'GET') await db.query('select tenant_id from lake.tenants for update')
  if (group === 'operations') return operations(ctx)
  if (group === 'sources') return sources(ctx)
  if (['connections', 'discoveries', 'connectors', 'access-domains'].includes(group)) return connections(ctx)
  return access(ctx)
}
