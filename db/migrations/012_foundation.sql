-- Append after the deployed P1 checksums.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='lake_control') THEN
    CREATE ROLE lake_control NOLOGIN;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname='lake_control'
    AND (rolsuper OR rolbypassrls OR rolcanlogin OR rolcreaterole)) THEN
    RAISE EXCEPTION 'Unsafe control role';
  END IF;
END $$;
ALTER TABLE lake.tenants ADD COLUMN name text, ADD COLUMN bootstrap_hash text;
ALTER TABLE lake.principals ADD COLUMN locked boolean NOT NULL DEFAULT false,
  ADD COLUMN kind text NOT NULL DEFAULT 'user' CHECK(kind IN ('user','service')),
  ADD COLUMN administrator boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT human_admin CHECK(NOT administrator OR (kind='user' AND NOT locked));
ALTER TABLE lake.workspaces ADD COLUMN name text;

CREATE TABLE lake.invitations (
  tenant_id uuid REFERENCES lake.tenants, invitation_id uuid DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL, issuer text NOT NULL, subject text NOT NULL,
  expires_at timestamptz NOT NULL, PRIMARY KEY(tenant_id,invitation_id),
  FOREIGN KEY(tenant_id,workspace_id) REFERENCES lake.workspaces
);
CREATE TABLE lake.actions (
  tenant_id uuid, workspace_id uuid, source_id uuid, principal_id uuid,
  action text CHECK(action IN ('upload','manage_connection','share','sync')),
  expires_at timestamptz,
  PRIMARY KEY(tenant_id,workspace_id,source_id,principal_id,action),
  FOREIGN KEY(tenant_id,workspace_id,source_id) REFERENCES lake.workspace_sources,
  FOREIGN KEY(tenant_id,workspace_id,principal_id) REFERENCES lake.memberships
);
CREATE TABLE lake.audit (
  tenant_id uuid, trace_id uuid DEFAULT gen_random_uuid(), actor_id uuid NOT NULL,
  target_id uuid NOT NULL, operation text NOT NULL, outcome text NOT NULL CHECK(outcome IN ('ok','denied')),
  reason text NOT NULL CHECK(reason IN ('allowed','forbidden')), created_at timestamptz DEFAULT clock_timestamp(),
  PRIMARY KEY(tenant_id,trace_id), FOREIGN KEY(tenant_id,actor_id) REFERENCES lake.principals
);
SELECT lake.isolate(('lake.'||t)::regclass) FROM unnest(ARRAY['actions','invitations','audit']) t;
CREATE POLICY active_member ON lake.memberships AS RESTRICTIVE FOR SELECT TO lake_reader
  USING (EXISTS (SELECT FROM lake.principals p WHERE p.tenant_id=memberships.tenant_id
    AND p.principal_id=memberships.principal_id AND NOT p.locked));
GRANT USAGE ON SCHEMA lake TO lake_control;
GRANT SELECT ON lake.tenants,lake.sources,lake.workspace_sources,lake.source_connections TO lake_control;
GRANT SELECT(tenant_id,connection_id,verified_version,config_version,verified_until) ON lake.connections TO lake_control;
GRANT UPDATE(authz_version) ON lake.tenants TO lake_control;
GRANT SELECT,INSERT ON lake.principals,lake.workspaces TO lake_control;
GRANT UPDATE(administrator,locked) ON lake.principals TO lake_control;
GRANT SELECT,INSERT,UPDATE,DELETE ON lake.invitations,lake.memberships,lake.actions,lake.source_grants TO lake_control;
GRANT INSERT ON lake.audit TO lake_control;
