CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
CREATE SCHEMA lake;
REVOKE ALL ON SCHEMA lake FROM PUBLIC;
CREATE DOMAIN lake.digest32 AS bytea CHECK (octet_length(VALUE)=32);
CREATE TABLE lake.tenants (
  tenant_id uuid PRIMARY KEY, authz_version bigint NOT NULL DEFAULT 1 CHECK (authz_version>0)
);
CREATE TABLE lake.principals (
  tenant_id uuid REFERENCES lake.tenants, principal_id uuid, issuer text NOT NULL, subject text NOT NULL,
  PRIMARY KEY (tenant_id,principal_id), UNIQUE (tenant_id,issuer,subject)
);
CREATE TABLE lake.workspaces (
  tenant_id uuid REFERENCES lake.tenants, workspace_id uuid, PRIMARY KEY (tenant_id,workspace_id)
);
CREATE TABLE lake.memberships (
  tenant_id uuid, workspace_id uuid, principal_id uuid, role_name text NOT NULL DEFAULT 'member', expires_at timestamptz,
  PRIMARY KEY (tenant_id,workspace_id,principal_id),
  FOREIGN KEY (tenant_id,workspace_id) REFERENCES lake.workspaces,
  FOREIGN KEY (tenant_id,principal_id) REFERENCES lake.principals
);
