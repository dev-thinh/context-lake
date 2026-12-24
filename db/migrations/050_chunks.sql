-- Per-occurrence evidence. The API may only read the ACL-projected functions.
CREATE TABLE lake.chunks (
 tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid NOT NULL, version_id uuid NOT NULL,
 occurrence_id uuid DEFAULT gen_random_uuid(), field_name text NOT NULL, ordinal integer NOT NULL,
 body text NOT NULL, input_hash text NOT NULL CHECK(input_hash ~ '^[0-9a-f]{64}$'),
 token_count integer NOT NULL CHECK(token_count BETWEEN 1 AND 416),
 billable integer NOT NULL CHECK(billable>0), parser text NOT NULL,
 locator text NOT NULL, parent text NOT NULL, start_offset integer NOT NULL, end_offset integer NOT NULL,
 tokens tsvector NOT NULL, CHECK(start_offset>=0 AND end_offset>start_offset),
 PRIMARY KEY(tenant_id,source_id,epoch,occurrence_id),
 UNIQUE(tenant_id,source_id,epoch,resource_id,version_id,field_name,ordinal),
 FOREIGN KEY(tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.resource_versions
);
CREATE INDEX chunks_fts ON lake.chunks USING gin(tokens);
SELECT lake.isolate('lake.chunks');
GRANT SELECT,INSERT,DELETE ON lake.chunks TO lake_worker;
GRANT SELECT ON lake.chunks TO lake_reader;
CREATE POLICY chunk_cleanup ON lake.chunks AS RESTRICTIVE FOR DELETE TO lake_worker
 USING(EXISTS(SELECT FROM lake.documents d JOIN lake.sources s USING(tenant_id,source_id)
 WHERE d.source_id=chunks.source_id AND d.deleted AND NOT d.held AND d.purge_after<=clock_timestamp()
 AND s.status='retired' AND s.provider='file'));
