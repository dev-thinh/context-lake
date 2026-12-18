-- Context Lake · DDL tham chiếu cho database trống. Không nạp dữ liệu hay cấp quyền.
-- Cần cài sẵn gói btree_gist và pgvector, kiểm soát quyền CREATE trên public.
BEGIN;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
CREATE SCHEMA lake;
SET LOCAL search_path = pg_catalog, lake, public;
CREATE DOMAIN lake.digest32 AS bytea CHECK (octet_length(VALUE) = 32);

CREATE TABLE lake.tenants (
    tenant_id uuid PRIMARY KEY,
    authz_version bigint NOT NULL DEFAULT 1 CHECK (authz_version > 0)
);
CREATE TABLE lake.principals (
    tenant_id uuid REFERENCES tenants, principal_id uuid, issuer text NOT NULL, subject text NOT NULL,
    PRIMARY KEY (tenant_id, principal_id), UNIQUE (tenant_id, issuer, subject)
);
CREATE TABLE lake.workspaces (
    tenant_id uuid REFERENCES tenants, workspace_id uuid,
    PRIMARY KEY (tenant_id, workspace_id)
);
CREATE TABLE lake.memberships (
    tenant_id uuid, workspace_id uuid, principal_id uuid, role_name text NOT NULL, expires_at timestamptz,
    PRIMARY KEY (tenant_id, workspace_id, principal_id),
    FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces,
    FOREIGN KEY (tenant_id, principal_id) REFERENCES principals
);
CREATE TABLE lake.connections (
    tenant_id uuid REFERENCES tenants, connection_id uuid, provider text NOT NULL,
    permission_domain uuid NOT NULL, secret_ref text NOT NULL, config_version bigint NOT NULL CHECK (config_version > 0),
    PRIMARY KEY (tenant_id, connection_id), UNIQUE (tenant_id, connection_id, provider, permission_domain)
);
CREATE TABLE lake.sources (
    tenant_id uuid REFERENCES tenants, source_id uuid, provider text NOT NULL, permission_domain uuid NOT NULL,
    external_container_id text NOT NULL, selector_key text NOT NULL,
    status text NOT NULL CHECK (status IN ('pending','active','blocked','retired')),
    config_version bigint NOT NULL CHECK (config_version > 0),
    PRIMARY KEY (tenant_id, source_id), UNIQUE (tenant_id, source_id, provider, permission_domain),
    UNIQUE (tenant_id, provider, external_container_id, selector_key, permission_domain)
);
CREATE TABLE lake.source_connections (
    tenant_id uuid, source_id uuid, connection_id uuid, provider text NOT NULL, permission_domain uuid NOT NULL,
    PRIMARY KEY (tenant_id, source_id, connection_id),
    FOREIGN KEY (tenant_id, source_id, provider, permission_domain) REFERENCES sources (tenant_id, source_id, provider, permission_domain),
    FOREIGN KEY (tenant_id, connection_id, provider, permission_domain) REFERENCES connections (tenant_id, connection_id, provider, permission_domain)
);
CREATE TABLE lake.workspace_sources (
    tenant_id uuid, workspace_id uuid, source_id uuid,
    PRIMARY KEY (tenant_id, workspace_id, source_id),
    FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces,
    FOREIGN KEY (tenant_id, source_id) REFERENCES sources
);
CREATE TABLE lake.source_epochs (
    tenant_id uuid, source_id uuid, epoch bigint CHECK (epoch > 0),
    PRIMARY KEY (tenant_id, source_id, epoch), FOREIGN KEY (tenant_id, source_id) REFERENCES sources
);
CREATE TABLE lake.operations (
    tenant_id uuid, operation_id uuid, actor_id uuid NOT NULL, action text NOT NULL,
    idempotency_key text NOT NULL, request_digest digest32 NOT NULL, status text NOT NULL,
    PRIMARY KEY (tenant_id, operation_id), UNIQUE (tenant_id, actor_id, action, idempotency_key),
    FOREIGN KEY (tenant_id, actor_id) REFERENCES principals
);
CREATE TABLE lake.publications (
    tenant_id uuid, source_id uuid, epoch bigint, revision bigint CHECK (revision > 0), parent_revision bigint,
    native_ref text NOT NULL, operation_id uuid NOT NULL, manifest_digest digest32 NOT NULL,
    published_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
    PRIMARY KEY (tenant_id, source_id, epoch, revision),
    FOREIGN KEY (tenant_id, source_id, epoch) REFERENCES source_epochs,
    FOREIGN KEY (tenant_id, operation_id) REFERENCES operations,
    FOREIGN KEY (tenant_id, source_id, epoch, parent_revision) REFERENCES publications,
    CHECK (parent_revision IS NOT DISTINCT FROM nullif(revision - 1, 0))
);
CREATE TABLE lake.enrichment_publications (
    tenant_id uuid, source_id uuid, epoch bigint, enrichment_revision bigint CHECK (enrichment_revision > 0),
    revision bigint NOT NULL, input_manifest digest32 NOT NULL, profile text NOT NULL,
    published_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
    PRIMARY KEY (tenant_id, source_id, epoch, enrichment_revision),
    FOREIGN KEY (tenant_id, source_id, epoch, revision) REFERENCES publications
);
-- NULL là chưa công bố. Không tạo publication giả cho revision 0.
CREATE TABLE lake.source_heads (
    tenant_id uuid, source_id uuid, epoch bigint NOT NULL, revision bigint, enrichment_revision bigint,
    PRIMARY KEY (tenant_id, source_id),
    FOREIGN KEY (tenant_id, source_id, epoch) REFERENCES source_epochs,
    FOREIGN KEY (tenant_id, source_id, epoch, revision) REFERENCES publications,
    FOREIGN KEY (tenant_id, source_id, epoch, enrichment_revision) REFERENCES enrichment_publications,
    CHECK (revision IS NOT NULL OR enrichment_revision IS NULL)
);
CREATE TABLE lake.sync_state (
    tenant_id uuid, source_id uuid, epoch bigint, partition_key text, filter_version bigint,
    committed_cursor bytea, covered_through timestamptz, verified_at timestamptz,
    coverage text NOT NULL CHECK (coverage IN ('unknown','partial','complete')),
    requested_seq bigint NOT NULL DEFAULT 0, processed_seq bigint NOT NULL DEFAULT 0,
    lease_token bigint NOT NULL DEFAULT 0, lease_until timestamptz,
    PRIMARY KEY (tenant_id, source_id, epoch, partition_key, filter_version),
    FOREIGN KEY (tenant_id, source_id, epoch) REFERENCES source_epochs,
    CHECK (processed_seq BETWEEN 0 AND requested_seq AND lease_token >= 0)
);
CREATE TABLE lake.resources (
    tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, kind text NOT NULL, external_id text NOT NULL,
    PRIMARY KEY (tenant_id, source_id, epoch, resource_id), UNIQUE (tenant_id, source_id, epoch, kind, external_id),
    FOREIGN KEY (tenant_id, source_id, epoch) REFERENCES source_epochs
);
CREATE TABLE lake.resource_acl (
    tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, acl_version bigint CHECK (acl_version > 0),
    state text NOT NULL CHECK (state IN ('verified','unknown','blocked')), verified_until timestamptz,
    policy_digest digest32 NOT NULL, CHECK (state <> 'verified' OR verified_until IS NOT NULL),
    PRIMARY KEY (tenant_id, source_id, epoch, resource_id, acl_version),
    FOREIGN KEY (tenant_id, source_id, epoch, resource_id) REFERENCES resources
);
CREATE TABLE lake.blobs (
    tenant_id uuid REFERENCES tenants, reuse_domain uuid, blob_id uuid,
    object_key text NOT NULL, generation text NOT NULL, content_digest digest32 NOT NULL,
    PRIMARY KEY (tenant_id, reuse_domain, blob_id), UNIQUE (tenant_id, object_key, generation)
);
CREATE TABLE lake.resource_versions (
    tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, version_id uuid, native_version text NOT NULL,
    valid_from bigint NOT NULL, valid_to bigint, state text NOT NULL CHECK (state IN ('live','tombstone')),
    record_hash digest32 NOT NULL, observed_at timestamptz NOT NULL, reuse_domain uuid NOT NULL,
    blob_id uuid, attributes jsonb NOT NULL DEFAULT '{}',
    PRIMARY KEY (tenant_id, source_id, epoch, resource_id, version_id),
    UNIQUE (tenant_id, source_id, epoch, resource_id, version_id, reuse_domain),
    FOREIGN KEY (tenant_id, source_id, epoch, resource_id) REFERENCES resources,
    FOREIGN KEY (tenant_id, source_id, epoch, valid_from) REFERENCES publications,
    FOREIGN KEY (tenant_id, source_id, epoch, valid_to) REFERENCES publications,
    FOREIGN KEY (tenant_id, reuse_domain, blob_id) REFERENCES blobs,
    CHECK (valid_from > 0 AND (valid_to IS NULL OR valid_to > valid_from)),
    CHECK (state <> 'tombstone' OR (blob_id IS NULL AND attributes = '{}'::jsonb)),
    EXCLUDE USING gist (tenant_id WITH =, source_id WITH =, epoch WITH =, resource_id WITH =,
                        int8range(valid_from, valid_to, '[)') WITH &&)
);
CREATE UNIQUE INDEX one_open_version ON lake.resource_versions (tenant_id, source_id, epoch, resource_id) WHERE valid_to IS NULL;
CREATE INDEX history ON lake.resource_versions (tenant_id, source_id, epoch, resource_id, valid_from DESC);
CREATE TABLE lake.aliases (
    tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, version_id uuid,
    namespace text, alias_key text, display_value text NOT NULL, normalizer_version text NOT NULL,
    PRIMARY KEY (tenant_id, source_id, epoch, resource_id, version_id, namespace, alias_key),
    FOREIGN KEY (tenant_id, source_id, epoch, resource_id, version_id) REFERENCES resource_versions
);
CREATE INDEX alias_lookup ON lake.aliases (tenant_id, source_id, epoch, namespace, alias_key);

-- Cạnh là một khẳng định. Các đầu mút có thể thuộc các source khác nhau trong cùng tenant.
CREATE TABLE lake.edges (
    tenant_id uuid, edge_id uuid, kind text NOT NULL, method text NOT NULL, confidence numeric(5,4) NOT NULL,
    from_source uuid NOT NULL, from_epoch bigint NOT NULL, from_id uuid NOT NULL,
    to_source uuid NOT NULL, to_epoch bigint NOT NULL, to_id uuid NOT NULL,
    owner_source uuid NOT NULL, owner_epoch bigint NOT NULL, owner_id uuid NOT NULL, owner_version uuid NOT NULL,
    edge_hash digest32 NOT NULL, anchor_no integer NOT NULL DEFAULT 1, e_from bigint, e_to bigint,
    PRIMARY KEY (tenant_id, edge_id), UNIQUE (tenant_id, owner_source, owner_epoch, edge_hash),
    FOREIGN KEY (tenant_id, from_source, from_epoch, from_id) REFERENCES resources,
    FOREIGN KEY (tenant_id, to_source, to_epoch, to_id) REFERENCES resources,
    FOREIGN KEY (tenant_id, owner_source, owner_epoch, owner_id, owner_version) REFERENCES resource_versions,
    FOREIGN KEY (tenant_id, owner_source, owner_epoch, e_from) REFERENCES enrichment_publications,
    FOREIGN KEY (tenant_id, owner_source, owner_epoch, e_to) REFERENCES enrichment_publications,
    CHECK (confidence BETWEEN 0 AND 1), CHECK (e_to IS NULL OR (e_from IS NOT NULL AND e_to > e_from))
);
CREATE INDEX edge_out ON lake.edges (tenant_id, from_source, from_epoch, from_id, kind, edge_id);
CREATE INDEX edge_in ON lake.edges (tenant_id, to_source, to_epoch, to_id, kind, edge_id);
CREATE TABLE lake.edge_evidence (
    tenant_id uuid, edge_id uuid, evidence_no integer CHECK (evidence_no > 0),
    source_id uuid NOT NULL, epoch bigint NOT NULL, resource_id uuid NOT NULL, version_id uuid NOT NULL,
    locator jsonb NOT NULL CHECK (jsonb_typeof(locator) = 'object' AND locator <> '{}'::jsonb),
    digest digest32 NOT NULL, extractor_version text NOT NULL,
    PRIMARY KEY (tenant_id, edge_id, evidence_no),
    FOREIGN KEY (tenant_id, edge_id) REFERENCES edges,
    FOREIGN KEY (tenant_id, source_id, epoch, resource_id, version_id) REFERENCES resource_versions
);
ALTER TABLE lake.edges ADD CONSTRAINT requires_evidence
    FOREIGN KEY (tenant_id, edge_id, anchor_no) REFERENCES edge_evidence DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX evidence_reverse ON lake.edge_evidence (tenant_id, source_id, epoch, resource_id, version_id, edge_id);
CREATE TABLE lake.edge_dependencies (
    tenant_id uuid, edge_id uuid, role_name text, dependency_id uuid,
    source_id uuid NOT NULL, epoch bigint NOT NULL, resource_id uuid NOT NULL,
    version_id uuid, fingerprint digest32, projection text,
    PRIMARY KEY (tenant_id, edge_id, role_name, dependency_id),
    FOREIGN KEY (tenant_id, edge_id) REFERENCES edges,
    FOREIGN KEY (tenant_id, source_id, epoch, resource_id) REFERENCES resources,
    FOREIGN KEY (tenant_id, source_id, epoch, resource_id, version_id) REFERENCES resource_versions,
    CHECK ((version_id IS NOT NULL AND fingerprint IS NULL AND projection IS NULL) OR
           (version_id IS NULL AND fingerprint IS NOT NULL AND projection IS NOT NULL))
);
CREATE INDEX dependency_reverse ON lake.edge_dependencies (tenant_id, source_id, epoch, resource_id, edge_id);
CREATE TABLE lake.reference_candidates (
    tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, version_id uuid, reference_id uuid,
    namespace text NOT NULL, lookup_digest digest32 NOT NULL, locator jsonb NOT NULL,
    resolution text NOT NULL CHECK (resolution IN ('pending','unresolved','ambiguous','resolved')),
    PRIMARY KEY (tenant_id, source_id, epoch, resource_id, version_id, reference_id),
    FOREIGN KEY (tenant_id, source_id, epoch, resource_id, version_id) REFERENCES resource_versions
);
CREATE INDEX reference_reverse ON lake.reference_candidates (tenant_id, namespace, lookup_digest);

CREATE TABLE lake.chunks (
    tenant_id uuid REFERENCES tenants, reuse_domain uuid, chunk_id uuid,
    content_digest digest32 NOT NULL, tokenizer_version text NOT NULL, text_clean text NOT NULL,
    search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, text_clean)) STORED,
    PRIMARY KEY (tenant_id, reuse_domain, chunk_id),
    UNIQUE (tenant_id, reuse_domain, tokenizer_version, content_digest)
);
CREATE INDEX body_fts ON lake.chunks USING gin (search_vector);
CREATE TABLE lake.manifest_items (
    tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, version_id uuid, ordinal integer CHECK (ordinal >= 0),
    occurrence_id uuid NOT NULL, reuse_domain uuid NOT NULL, chunk_id uuid NOT NULL,
    section_key text NOT NULL, locator jsonb NOT NULL CHECK (jsonb_typeof(locator) = 'object' AND locator <> '{}'::jsonb),
    token_count integer NOT NULL CHECK (token_count > 0), chunker_version text NOT NULL,
    PRIMARY KEY (tenant_id, source_id, epoch, resource_id, version_id, ordinal),
    UNIQUE (tenant_id, source_id, epoch, resource_id, version_id, occurrence_id),
    UNIQUE (tenant_id, source_id, epoch, resource_id, version_id, occurrence_id, reuse_domain, chunk_id),
    FOREIGN KEY (tenant_id, source_id, epoch, resource_id, version_id, reuse_domain)
        REFERENCES resource_versions (tenant_id, source_id, epoch, resource_id, version_id, reuse_domain),
    FOREIGN KEY (tenant_id, reuse_domain, chunk_id) REFERENCES chunks
);
CREATE INDEX manifest_reverse ON lake.manifest_items (tenant_id, reuse_domain, chunk_id);
CREATE TABLE lake.embeddings (
    tenant_id uuid REFERENCES tenants, reuse_domain uuid, embedding_id uuid,
    profile text NOT NULL, input_hash digest32 NOT NULL, value vector(384) NOT NULL,
    PRIMARY KEY (tenant_id, reuse_domain, embedding_id),
    UNIQUE (tenant_id, reuse_domain, profile, input_hash),
    UNIQUE (tenant_id, reuse_domain, embedding_id, profile, input_hash),
    CHECK (vector_norm(value) BETWEEN 0.999 AND 1.001)
);
CREATE TABLE lake.vector_bindings (
    tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, version_id uuid, occurrence_id uuid,
    reuse_domain uuid NOT NULL, chunk_id uuid NOT NULL, embedding_id uuid NOT NULL,
    profile text, input_hash digest32 NOT NULL, e_from bigint, e_to bigint,
    PRIMARY KEY (tenant_id, source_id, epoch, resource_id, version_id, occurrence_id, profile, e_from),
    FOREIGN KEY (tenant_id, source_id, epoch, resource_id, version_id, occurrence_id, reuse_domain, chunk_id)
        REFERENCES manifest_items (tenant_id, source_id, epoch, resource_id, version_id, occurrence_id, reuse_domain, chunk_id),
    FOREIGN KEY (tenant_id, reuse_domain, embedding_id, profile, input_hash)
        REFERENCES embeddings (tenant_id, reuse_domain, embedding_id, profile, input_hash),
    FOREIGN KEY (tenant_id, source_id, epoch, e_from) REFERENCES enrichment_publications,
    FOREIGN KEY (tenant_id, source_id, epoch, e_to) REFERENCES enrichment_publications,
    CHECK (e_to IS NULL OR e_to > e_from),
    EXCLUDE USING gist (tenant_id WITH =, source_id WITH =, epoch WITH =, resource_id WITH =,
        version_id WITH =, occurrence_id WITH =, profile WITH =, int8range(e_from, e_to, '[)') WITH &&)
);
CREATE INDEX binding_reverse ON lake.vector_bindings (tenant_id, reuse_domain, embedding_id);
CREATE TABLE lake.read_snapshots (
    tenant_id uuid, snapshot_id uuid, actor_id uuid NOT NULL, workspace_id uuid,
    authz_version bigint NOT NULL, scope_digest digest32 NOT NULL, policy_version text NOT NULL, ranking_version text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT transaction_timestamp(), expires_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, snapshot_id), CHECK (expires_at > created_at),
    FOREIGN KEY (tenant_id, actor_id) REFERENCES principals,
    FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces
);
CREATE INDEX snapshot_expiry ON lake.read_snapshots (tenant_id, actor_id, expires_at);
CREATE TABLE lake.snapshot_sources (
    tenant_id uuid, snapshot_id uuid, source_id uuid, epoch bigint NOT NULL, revision bigint NOT NULL,
    enrichment_revision bigint, coverage text NOT NULL CHECK (coverage IN ('unknown','partial','complete')),
    observed_at timestamptz NOT NULL, verified_at timestamptz,
    PRIMARY KEY (tenant_id, snapshot_id, source_id),
    FOREIGN KEY (tenant_id, snapshot_id) REFERENCES read_snapshots ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, source_id, epoch, revision) REFERENCES publications,
    FOREIGN KEY (tenant_id, source_id, epoch, enrichment_revision) REFERENCES enrichment_publications
);
CREATE INDEX pinned_revision ON lake.snapshot_sources (tenant_id, source_id, epoch, revision);
CREATE TABLE lake.outbox (
    tenant_id uuid, event_id uuid, operation_id uuid NOT NULL, event_kind text NOT NULL,
    payload_ref uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT transaction_timestamp(), delivered_at timestamptz,
    PRIMARY KEY (tenant_id, event_id), FOREIGN KEY (tenant_id, operation_id) REFERENCES operations
);
CREATE INDEX dispatch ON lake.outbox (tenant_id, created_at, event_id) WHERE delivered_at IS NULL;
CREATE TABLE lake.jobs (
    tenant_id uuid, job_id uuid, event_id uuid NOT NULL, job_kind text NOT NULL, dedupe_key digest32 NOT NULL,
    status text NOT NULL CHECK (status IN ('ready','leased','done','dead','cancelled')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0), available_at timestamptz NOT NULL,
    lease_until timestamptz, lease_token bigint NOT NULL DEFAULT 0 CHECK (lease_token >= 0),
    PRIMARY KEY (tenant_id, job_id), UNIQUE (tenant_id, job_kind, dedupe_key),
    FOREIGN KEY (tenant_id, event_id) REFERENCES outbox,
    CHECK ((status = 'leased') = (lease_until IS NOT NULL))
);
CREATE INDEX ready_jobs ON lake.jobs (tenant_id, available_at, job_id) WHERE status = 'ready';
CREATE INDEX expired_leases ON lake.jobs (tenant_id, lease_until) WHERE status = 'leased';

-- Schema mới chỉ chứa bảng tenant. RLS là lớp cô lập tenant, không thay kiểm tra quyền từng đối tượng.
DO $rls$
DECLARE tab record;
BEGIN
    FOR tab IN SELECT tablename FROM pg_tables WHERE schemaname = 'lake' LOOP
        EXECUTE format('ALTER TABLE lake.%I ENABLE ROW LEVEL SECURITY', tab.tablename);
        EXECUTE format('ALTER TABLE lake.%I FORCE ROW LEVEL SECURITY', tab.tablename);
        EXECUTE format($policy$
            CREATE POLICY tenant_isolation ON lake.%I
              USING (tenant_id = nullif(current_setting('lake.tenant_id', true), '')::uuid
                     AND nullif(current_setting('lake.actor_id', true), '')::uuid IS NOT NULL)
              WITH CHECK (tenant_id = nullif(current_setting('lake.tenant_id', true), '')::uuid
                     AND nullif(current_setting('lake.actor_id', true), '')::uuid IS NOT NULL)
        $policy$, tab.tablename);
    END LOOP;
END
$rls$;
REVOKE ALL ON SCHEMA lake FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA lake FROM PUBLIC;
COMMIT;
