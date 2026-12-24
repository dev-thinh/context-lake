-- No row means disabled. An explicit, source-scoped approval is required even
-- for local simulations. Limits cover all profiles in this source epoch.
CREATE TABLE lake.enrichment (
 tenant_id uuid, source_id uuid, epoch bigint,
 profile text CHECK(profile IN ('fake-v1','fake-v2')), fields text[] NOT NULL,
 token_limit bigint NOT NULL CHECK(token_limit>=0),
 enrichment_revision bigint NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,source_id,epoch),
 FOREIGN KEY(tenant_id,source_id,epoch) REFERENCES lake.source_epochs
);

-- Each attempt is its own reservation. NULL charged means the full hold is
-- outstanding. A dispatched attempt is never leased twice, even on timeout.
CREATE TABLE lake.embedding_jobs (
 tenant_id uuid, source_id uuid, epoch bigint, job_id uuid DEFAULT gen_random_uuid(),
 occurrence_id uuid NOT NULL, owner_id uuid, profile text NOT NULL,
 reuse_domain lake.digest32 NOT NULL, input_hash text NOT NULL,
 billable integer NOT NULL CHECK(billable>0), charged integer,
 state text NOT NULL DEFAULT 'ready' CHECK(state IN ('ready','leased','done','dead','cancelled')),
 lease_until timestamptz, embedding public.vector,
 PRIMARY KEY(tenant_id,source_id,epoch,job_id),
 FOREIGN KEY(tenant_id,source_id,epoch) REFERENCES lake.enrichment,
 CHECK((charged IS NULL)=(state IN ('ready','leased')) AND charged BETWEEN 0 AND billable),
 CHECK((lease_until IS NOT NULL)=(state='leased')),
 CHECK((embedding IS NOT NULL)=(state='done')),
 CHECK(profile IN ('fake-v1','fake-v2') AND
       public.vector_dims(embedding)=CASE profile WHEN 'fake-v1' THEN 64 ELSE 96 END)
);
CREATE UNIQUE INDEX embedding_key ON lake.embedding_jobs(tenant_id,source_id,epoch,profile,reuse_domain,input_hash)
 WHERE state IN ('ready','leased','done');
CREATE INDEX embedding_queue ON lake.embedding_jobs(tenant_id,source_id,epoch,state,job_id)
 WHERE state IN ('ready','leased');
-- Authorization is applied before the exact cosine scan. Approximate top-K
-- over a mixed population would drop permitted candidates before filtering.
CREATE TABLE lake.vector_bindings (
 tenant_id uuid, source_id uuid, epoch bigint, occurrence_id uuid, job_id uuid,
 PRIMARY KEY(tenant_id,source_id,epoch,occurrence_id,job_id),
 FOREIGN KEY(tenant_id,source_id,epoch,occurrence_id) REFERENCES lake.chunks ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,source_id,epoch,job_id) REFERENCES lake.embedding_jobs
);
SELECT lake.isolate(('lake.'||t)::regclass) FROM unnest(ARRAY['enrichment','embedding_jobs','vector_bindings']) t;
GRANT SELECT,INSERT,UPDATE ON lake.enrichment,lake.embedding_jobs TO lake_worker;
GRANT SELECT,INSERT ON lake.vector_bindings TO lake_worker;
GRANT SELECT ON lake.enrichment,lake.embedding_jobs,lake.vector_bindings TO lake_reader;
GRANT SELECT(tenant_id,source_id,epoch,revision) ON lake.outbox TO lake_reader;

-- The existing file purge policy gates deletion of the last chunk. Preserve
-- settlement history, but do not retain a vector or reservation past purge.
CREATE FUNCTION lake.purge_embeddings() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 UPDATE lake.embedding_jobs j SET state='cancelled',embedding=NULL,lease_until=NULL,
   charged=coalesce(j.charged,CASE WHEN j.state='ready' THEN 0 ELSE j.billable END)
 FROM (SELECT DISTINCT tenant_id,source_id,epoch FROM removed_chunks) d
 WHERE (j.tenant_id,j.source_id,j.epoch)=(d.tenant_id,d.source_id,d.epoch)
 AND j.state IN ('ready','leased','done') AND NOT EXISTS(
   SELECT FROM lake.chunks c WHERE (c.tenant_id,c.source_id,c.epoch)=(d.tenant_id,d.source_id,d.epoch));
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION lake.purge_embeddings FROM PUBLIC;
CREATE TRIGGER purge_embeddings AFTER DELETE ON lake.chunks
 REFERENCING OLD TABLE AS removed_chunks FOR EACH STATEMENT EXECUTE FUNCTION lake.purge_embeddings();

-- Re-evaluate the same predicate at planning, dispatch, settlement and read.
-- The reuse domain includes the owner and the policy for this field alone.
-- Grants must authorize a real reader in BOTH the published and current ACL.
CREATE VIEW lake.embedding_inputs WITH (security_invoker=true) AS
 SELECT c.tenant_id,c.source_id,c.epoch,c.occurrence_id,c.input_hash,c.billable,c.body,
        e.profile,d.owner_id,
        sha256(convert_to(jsonb_build_array('clean-v1',d.owner_id,c.field_name,rights.readers)::text,'UTF8')) reuse_domain
 FROM lake.chunks c JOIN lake.enrichment e USING(tenant_id,source_id,epoch)
 JOIN lake.sources s USING(tenant_id,source_id)
 JOIN lake.heads h USING(tenant_id,source_id,epoch)
 JOIN lake.outbox o USING(tenant_id,source_id,epoch,revision)
 JOIN lake.resources r USING(tenant_id,source_id,epoch,resource_id)
 JOIN lake.resource_versions v USING(tenant_id,source_id,epoch,resource_id,version_id)
 LEFT JOIN lake.documents d USING(tenant_id,source_id)
 JOIN lake.resource_acl original ON (original.tenant_id,original.source_id,original.epoch,original.resource_id)
   =(c.tenant_id,c.source_id,c.epoch,c.resource_id) AND original.acl_version=coalesce((
     SELECT a.acl_version FROM lake.revision_acl a
     WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id)=(c.tenant_id,c.source_id,c.epoch,c.resource_id)
       AND a.revision BETWEEN v.valid_from AND h.revision ORDER BY a.revision DESC LIMIT 1),v.acl_version)
 CROSS JOIN LATERAL (
   SELECT a.state,a.readers,a.verified_until FROM lake.resource_acl a
   WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id)=(c.tenant_id,c.source_id,c.epoch,c.resource_id)
   ORDER BY a.acl_version DESC LIMIT 1
 ) latest
 CROSS JOIN LATERAL (
   SELECT array_agg(key ORDER BY key) readers FROM jsonb_each(original.readers)
   WHERE value ? c.field_name AND (latest.readers->key) ? c.field_name
 ) rights
 WHERE e.profile IS NOT NULL AND c.field_name=ANY(e.fields)
 AND s.status='active' AND r.retired_at IS NULL AND v.state='live'
 AND v.valid_to IS NULL AND v.valid_from<=h.revision AND d.deleted IS NOT TRUE
 AND original.state='verified' AND latest.state='verified' AND latest.verified_until>statement_timestamp()
 AND NOT EXISTS(SELECT FROM lake.source_epochs a WHERE a.source_id=c.source_id AND a.epoch>c.epoch)
 AND EXISTS(SELECT FROM jsonb_array_elements(s.selection) part
   WHERE part->>'partition'=v.evidence->>'partition' AND (part->'fields') ? c.field_name)
 AND EXISTS(
   SELECT FROM lake.source_grants g JOIN lake.memberships m USING(tenant_id,workspace_id,principal_id)
   JOIN lake.principals p USING(tenant_id,principal_id)
   WHERE g.source_id=c.source_id AND NOT p.locked AND p.principal_id::text=ANY(rights.readers)
     AND (d.owner_id IS NULL OR d.owner_id=p.principal_id)
     AND (g.expires_at IS NULL OR g.expires_at>statement_timestamp())
     AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp()))
 AND (s.provider='file' OR EXISTS(
   SELECT FROM lake.streams t JOIN lake.connections k USING(tenant_id,connection_id,config_version,probe_hash)
   JOIN lake.sync_parts p USING(tenant_id,source_id,epoch,fingerprint)
   WHERE t.source_id=c.source_id AND t.epoch=c.epoch AND p.partition=v.evidence->>'partition'
     AND p.coverage='complete' AND k.state='verified' AND k.verified_version=k.config_version
     AND k.verified_until>statement_timestamp()));

CREATE VIEW lake.current_vectors WITH (security_invoker=true) AS
 SELECT b.tenant_id,b.source_id,b.epoch,b.occurrence_id,j.profile,j.embedding
 FROM lake.vector_bindings b JOIN lake.embedding_jobs j USING(tenant_id,source_id,epoch,job_id)
 JOIN lake.embedding_inputs i ON (i.tenant_id,i.source_id,i.epoch,i.occurrence_id) =
   (b.tenant_id,b.source_id,b.epoch,b.occurrence_id)
   AND (i.profile,i.reuse_domain,i.input_hash)=(j.profile,j.reuse_domain,j.input_hash)
 WHERE j.state='done';
GRANT SELECT ON lake.embedding_inputs,lake.current_vectors TO lake_worker,lake_reader;
