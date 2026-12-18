CREATE TABLE lake.documents (
 tenant_id uuid, document_id uuid, owner_id uuid NOT NULL, source_id uuid,
 title text NOT NULL, revision bigint NOT NULL DEFAULT 0, bytes bigint NOT NULL DEFAULT 0,
 deleted boolean NOT NULL DEFAULT false, created_at timestamptz DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,document_id), UNIQUE(tenant_id,source_id),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES lake.principals,
 FOREIGN KEY(tenant_id,source_id) REFERENCES lake.sources,
 FOREIGN KEY(tenant_id,document_id) REFERENCES lake.workspaces
);
CREATE TABLE lake.uploads (
 tenant_id uuid, operation_id uuid, document_id uuid NOT NULL, owner_id uuid NOT NULL,
 request_key text NOT NULL, fingerprint text NOT NULL, base_revision bigint NOT NULL,
 filename text NOT NULL, title text NOT NULL, bytes bigint NOT NULL CHECK(bytes>=0),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','complete','failed','cancelled')),
 deleting boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,operation_id), UNIQUE(tenant_id,owner_id,request_key),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES lake.principals,
 FOREIGN KEY(tenant_id,document_id) REFERENCES lake.documents
);
CREATE UNIQUE INDEX one_upload ON lake.uploads(tenant_id,document_id) WHERE state='queued';
CREATE INDEX waiting_uploads ON lake.uploads(tenant_id,created_at) WHERE state='queued';
SELECT lake.isolate('lake.documents');
SELECT lake.isolate('lake.uploads');
CREATE POLICY private_docs ON lake.documents AS RESTRICTIVE TO lake_control
 USING(owner_id=current_setting('lake.actor_id')::uuid);
CREATE POLICY private_ops ON lake.uploads AS RESTRICTIVE TO lake_control
 USING(owner_id=current_setting('lake.actor_id')::uuid);
GRANT SELECT,INSERT,UPDATE(deleted) ON lake.documents TO lake_control;
GRANT SELECT,INSERT,UPDATE(state) ON lake.uploads TO lake_control;
GRANT SELECT,UPDATE ON lake.uploads,lake.documents TO lake_worker;
GRANT INSERT ON lake.source_grants TO lake_worker;
GRANT UPDATE(status) ON lake.sources TO lake_worker;
GRANT SELECT ON lake.documents TO lake_reader;
