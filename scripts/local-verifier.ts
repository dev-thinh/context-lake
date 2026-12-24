import pg from 'pg'
import { randomBytes } from 'node:crypto'

export async function createVerifierPool(db: pg.Client, host: string, database: string) {
  // Isolated login for local PDI verification. Neither the API role nor the
  // crawler receives permission to insert developer decisions.
  const verifierPassword = randomBytes(32).toString('hex')
  if (!(await db.query("select from pg_roles where rolname='local_pdi_verifier'")).rowCount)
    await db.query('create role local_pdi_verifier login noinherit')
  await db.query("alter role local_pdi_verifier password '" + verifierPassword + "'")
  await db.query(`
  grant usage on schema lake to local_pdi_verifier;
  grant select(tenant_id,authz_version),update(authz_version) on lake.tenants to local_pdi_verifier;
  grant select on lake.sources,lake.streams,lake.heads,lake.connections,lake.source_grants,
    lake.memberships,lake.source_epochs,lake.source_connections,lake.principals to local_pdi_verifier;
  grant select (tenant_id,source_id,epoch,resource_id,external_id) on lake.resources to local_pdi_verifier;
  grant select (tenant_id,source_id,epoch,resource_id,version_id,state,native_version,valid_from,valid_to)
    on lake.resource_versions to local_pdi_verifier;
  grant update(developer_required) on lake.sources to local_pdi_verifier;
  grant select,insert,delete,update(revoked) on lake.developer_access to local_pdi_verifier;
  grant insert on lake.developer_fields,lake.developer_work to local_pdi_verifier;
`)
  const verifierPool = new pg.Pool({
    host,
    database,
    user: 'local_pdi_verifier',
    password: verifierPassword,
    max: 1,
    statement_timeout: 15000,
  })
  verifierPool.on('error', () => console.warn('verifier_pool_error'))
  return verifierPool
}
