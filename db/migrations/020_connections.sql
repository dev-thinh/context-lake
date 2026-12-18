ALTER TABLE lake.connections ADD COLUMN origin text, ADD COLUMN name text,
 ADD COLUMN state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','verified','failed','paused','removed')),
 ADD COLUMN probe_hash text, ADD COLUMN events boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX one_secret ON lake.connections(tenant_id,secret_ref) WHERE origin IS NOT NULL AND state<>'removed';
GRANT SELECT(provider,permission_domain,external_container_id,origin,name,state,probe_hash,events),INSERT,
 UPDATE(secret_ref,config_version,verified_version,verified_until,state,probe_hash,events) ON lake.connections TO lake_control;
GRANT UPDATE(verified_version,verified_until,state,probe_hash,events) ON lake.connections TO lake_worker;
GRANT INSERT ON lake.audit TO lake_worker;
GRANT INSERT,UPDATE(status) ON lake.sources TO lake_control;
GRANT INSERT ON lake.workspace_sources,lake.source_connections,lake.source_epochs TO lake_control;
GRANT SELECT ON lake.source_epochs TO lake_control;
CREATE TABLE lake.discovery (
 tenant_id uuid, discovery_id uuid DEFAULT gen_random_uuid(), connection_id uuid NOT NULL,
 config_version bigint NOT NULL, probe_hash text NOT NULL, catalog jsonb NOT NULL,
 expires_at timestamptz NOT NULL, PRIMARY KEY(tenant_id,discovery_id),
 FOREIGN KEY(tenant_id,connection_id) REFERENCES lake.connections
);
SELECT lake.isolate('lake.discovery');
GRANT INSERT,SELECT ON lake.discovery TO lake_worker;
GRANT SELECT ON lake.discovery TO lake_control;
CREATE TABLE lake.probes (
 tenant_id uuid, operation_id uuid DEFAULT gen_random_uuid(), connection_id uuid NOT NULL,
 config_version bigint NOT NULL, kind text NOT NULL CHECK(kind IN ('test','discover')),
 state text NOT NULL DEFAULT 'queued', discovery_id uuid,
 PRIMARY KEY(tenant_id,operation_id),
 FOREIGN KEY(tenant_id,connection_id) REFERENCES lake.connections,
 FOREIGN KEY(tenant_id,discovery_id) REFERENCES lake.discovery
);
CREATE UNIQUE INDEX pending_probe ON lake.probes(tenant_id,connection_id,kind,config_version) WHERE state='queued';
SELECT lake.isolate('lake.probes');
GRANT SELECT,INSERT ON lake.probes TO lake_control;
GRANT SELECT,UPDATE ON lake.probes TO lake_worker;
GRANT UPDATE(state) ON lake.probes TO lake_control;
