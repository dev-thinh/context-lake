import { createPublicKey } from 'node:crypto'
import { privateStore } from '../storage/objects.ts'
import type { Sql } from '../db/transaction.ts'
export function trust(env: NodeJS.ProcessEnv) {
  const { OIDC_ISSUER: issuer, OIDC_AUDIENCE: audience, OIDC_PUBLIC_KEY: publicKey } = env
  if (!issuer || !audience || !publicKey || createPublicKey(publicKey).asymmetricKeyType !== 'rsa')
    throw Error('missing_identity')
  return { issuer, audience, publicKey }
}
export async function ready(db: Sql, root: string, role: 'lake_control' | 'lake_worker') {
  await privateStore(root)
  const { rows } = await db.query(
    `select from pg_roles where rolname=session_user and not rolsuper and not rolbypassrls
    and not rolcreaterole and not rolcreatedb and pg_has_role(session_user,$1::name,'MEMBER')
    and not exists(select from pg_roles r where r.rolname<>$1::name and
      (r.rolsuper or r.rolbypassrls or r.rolcreaterole or r.rolname in ('lake_control','lake_worker','lake_reader'))
      and pg_has_role(session_user,r.oid,'MEMBER'))
    and not pg_is_in_recovery() and not exists(select from pg_class where relnamespace='lake'::regnamespace and relowner=pg_roles.oid)
    and (select count(*) from pg_class where relnamespace='lake'::regnamespace and relname in ('audit','resources','field_objects','revision_acl','streams','sync_parts','reservations','probes','documents','uploads','heads','outbox','object_gc','remote_objects') and relforcerowsecurity and relrowsecurity)=14`,
    [role],
  )
  if (rows.length !== 1) throw Error('not_ready')
}
