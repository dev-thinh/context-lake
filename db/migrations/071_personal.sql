ALTER TABLE lake.personal DROP CONSTRAINT personal_category_check,
 ADD CHECK(category IN ('views','annotations','collections','preferences'));
CREATE UNIQUE INDEX one_preference ON lake.personal(tenant_id,owner_id,workspace_id)
 NULLS NOT DISTINCT WHERE category='preferences';

CREATE TABLE lake.session_files(
 tenant_id uuid,owner_id uuid,file_id uuid DEFAULT gen_random_uuid(),workspace_id uuid,
 name text NOT NULL,body text NOT NULL CHECK(octet_length(body) BETWEEN 1 AND 65536),
 expires_at timestamptz NOT NULL,PRIMARY KEY(tenant_id,owner_id,file_id),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES lake.principals,
 FOREIGN KEY(tenant_id,workspace_id) REFERENCES lake.workspaces
);
SELECT lake.isolate('lake.session_files');
CREATE POLICY owner_only ON lake.session_files AS RESTRICTIVE TO lake_control
 USING(owner_id=current_setting('lake.actor_id')::uuid);
CREATE INDEX session_expiry ON lake.session_files(tenant_id,expires_at);
GRANT SELECT,INSERT,DELETE ON lake.session_files TO lake_control;
GRANT SELECT,DELETE ON lake.session_files TO lake_worker;
CREATE POLICY expired_only ON lake.session_files AS RESTRICTIVE TO lake_worker USING(expires_at<=statement_timestamp());

CREATE FUNCTION lake.collection_sources(ws uuid, refs uuid[], requested uuid[]) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH targets AS MATERIALIZED (
 SELECT DISTINCT t,source_id FROM lake.visible_graph_nodes(ws,true) v JOIN unnest(refs) t
 ON v.resource_id=t OR v.document_id=t
 ), candidates AS (
 SELECT DISTINCT source_id FROM targets UNION SELECT unnest(requested)
 ), sources AS (
 SELECT * FROM lake.context_sources(ws,coalesce((SELECT jsonb_agg(jsonb_build_object('source_id',source_id)) FROM candidates),'[]'),true)
 WHERE source_id IN (SELECT source_id FROM candidates) AND authorized AND valid
 )
 SELECT CASE WHEN (SELECT count(DISTINCT t) FROM targets)=cardinality(refs)
 AND (SELECT count(*) FROM sources)=(SELECT count(*) FROM candidates)
 THEN ARRAY(SELECT source_id FROM sources ORDER BY source_id) END
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.collection_sources OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.collection_sources FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.collection_sources TO lake_control;
