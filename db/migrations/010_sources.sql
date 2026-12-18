CREATE TABLE lake.connections (
  tenant_id uuid REFERENCES lake.tenants, connection_id uuid, provider text NOT NULL CHECK(provider<>'file'),
  permission_domain uuid NOT NULL, external_container_id text NOT NULL, secret_ref text NOT NULL,
  config_version bigint NOT NULL CHECK(config_version>0), verified_version bigint, verified_until timestamptz,
  PRIMARY KEY (tenant_id,connection_id),
  UNIQUE (tenant_id,connection_id,provider,permission_domain,external_container_id)
);
CREATE TABLE lake.sources (
  tenant_id uuid REFERENCES lake.tenants, source_id uuid DEFAULT gen_random_uuid(), name text NOT NULL,
  provider text NOT NULL, permission_domain uuid NOT NULL, external_container_id text NOT NULL,
  selector_key lake.digest32 NOT NULL, selection jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','blocked','retired')),
  config_version bigint NOT NULL DEFAULT 1 CHECK(config_version>0),
  PRIMARY KEY (tenant_id,source_id),
  UNIQUE (tenant_id,source_id,provider,permission_domain,external_container_id),
  UNIQUE (tenant_id,provider,external_container_id,selector_key,permission_domain)
);
CREATE TABLE lake.source_connections (
  tenant_id uuid, source_id uuid, connection_id uuid, provider text NOT NULL,
  permission_domain uuid NOT NULL, external_container_id text NOT NULL,
  PRIMARY KEY (tenant_id,source_id,connection_id),
  FOREIGN KEY (tenant_id,source_id,provider,permission_domain,external_container_id)
    REFERENCES lake.sources(tenant_id,source_id,provider,permission_domain,external_container_id),
  FOREIGN KEY (tenant_id,connection_id,provider,permission_domain,external_container_id)
    REFERENCES lake.connections(tenant_id,connection_id,provider,permission_domain,external_container_id)
);
CREATE TABLE lake.workspace_sources (
  tenant_id uuid, workspace_id uuid, source_id uuid, PRIMARY KEY (tenant_id,workspace_id,source_id),
  FOREIGN KEY (tenant_id,workspace_id) REFERENCES lake.workspaces,
  FOREIGN KEY (tenant_id,source_id) REFERENCES lake.sources
);
CREATE TABLE lake.source_epochs (
  tenant_id uuid, source_id uuid, epoch bigint CHECK(epoch>0),
  PRIMARY KEY (tenant_id,source_id,epoch), FOREIGN KEY (tenant_id,source_id) REFERENCES lake.sources
);
CREATE TABLE lake.source_grants (
  tenant_id uuid, workspace_id uuid, source_id uuid, principal_id uuid, expires_at timestamptz,
  PRIMARY KEY (tenant_id,workspace_id,source_id,principal_id),
  FOREIGN KEY (tenant_id,workspace_id,source_id) REFERENCES lake.workspace_sources,
  FOREIGN KEY (tenant_id,workspace_id,principal_id) REFERENCES lake.memberships
);
SELECT lake.isolate(('lake.'||t)::regclass) FROM unnest(ARRAY['sources','connections','source_connections',
  'workspace_sources','source_epochs','source_grants']) t;
GRANT SELECT,INSERT ON lake.sources,lake.source_connections,lake.workspace_sources,lake.source_epochs TO lake_worker;
GRANT SELECT ON lake.connections,lake.source_grants TO lake_worker;
GRANT SELECT ON lake.sources,lake.source_connections,lake.connections,lake.source_grants TO lake_reader;
