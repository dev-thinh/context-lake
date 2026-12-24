-- Only E5 jobs have this dimension. The partial index also excludes queued,
-- cancelled and purged jobs. It is never itself an authorization boundary.
CREATE INDEX embedding_jobs_e5_cosine ON lake.embedding_jobs USING hnsw
 ((embedding::public.vector(384)) public.vector_cosine_ops)
 WHERE profile='e5-small-int8-v1' AND state='done';

-- Carry the authorized occurrence through scoring so callers don't need to
-- rescan the entire snapshot to recover evidence for the nearest 50 hits.
CREATE FUNCTION lake.context_semantic_rows(ws uuid,pins jsonb,kinds text[],tags text[],q public.vector)
RETURNS TABLE(hit uuid,distance float8,citation jsonb,document uuid,body text,limited boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog SET jit=off
 SET hnsw.ef_search=200 AS $$
 WITH eligible AS MATERIALIZED (
  SELECT i.tenant_id,i.source_id,i.epoch,i.occurrence_id,i.profile,i.reuse_domain,i.input_hash
  FROM lake.embedding_inputs i JOIN lake.sources s USING(tenant_id,source_id)
  WHERE i.profile='e5-small-int8-v1' AND (s.provider='file' OR s.local_semantic)
   AND q IS NOT NULL AND public.vector_dims(q)=384
   AND (i.source_id,i.epoch) IN (SELECT source_id,epoch FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint))
 ), permitted AS MATERIALIZED (
  SELECT i.tenant_id,i.source_id,i.epoch,b.job_id,i.reuse_domain,i.input_hash,
         r.id,r.resource,r.citation,r.document,r.body
  FROM eligible i JOIN lake.vector_bindings b USING(tenant_id,source_id,epoch,occurrence_id)
  JOIN lake.context_rows(ws,pins,null,null,null,kinds,tags) r
   ON i.occurrence_id=r.id AND i.source_id=r.source AND i.epoch=(r.citation->>'epoch')::bigint
 ), nearest AS MATERIALIZED (
  -- Keep the indexed distance operator unmodified and filter inside LIMIT.
  -- Overfetch jobs because a binding may be shared by several occurrences.
  SELECT j.tenant_id,j.source_id,j.epoch,j.job_id,j.reuse_domain,j.input_hash,j.embedding
  FROM lake.embedding_jobs j
  WHERE j.profile='e5-small-int8-v1' AND j.state='done'
   AND (SELECT count(*) FROM permitted)>=1000
   AND (j.tenant_id,j.source_id,j.epoch,j.job_id,j.reuse_domain,j.input_hash) IN
     (SELECT tenant_id,source_id,epoch,job_id,reuse_domain,input_hash FROM permitted)
  ORDER BY j.embedding::public.vector(384) OPERATOR(public.<=>) q
  LIMIT 100
 ), approximate AS MATERIALIZED (
  SELECT p.id,p.resource,p.document,j.embedding OPERATOR(public.<=>) q AS distance
  FROM permitted p JOIN nearest j USING(tenant_id,source_id,epoch,job_id,reuse_domain,input_hash)
  WHERE (SELECT count(*) FROM nearest)=100
 ), enough AS (
  -- A hundred jobs from one long document are not a full result set.
  SELECT count(DISTINCT document)>50 ok FROM approximate WHERE distance<1
 ), scored AS (
  SELECT * FROM approximate WHERE (SELECT ok FROM enough)
  UNION ALL
  -- Small or selective snapshots and underfilled ANN scans use an exact scan.
  SELECT p.id,p.resource,p.document,j.embedding OPERATOR(public.<=>) q
  FROM permitted p JOIN lake.embedding_jobs j USING(tenant_id,source_id,epoch,job_id,reuse_domain,input_hash)
  WHERE j.profile='e5-small-int8-v1' AND j.state='done' AND NOT (SELECT ok FROM enough)
 ), best AS (
  SELECT DISTINCT ON (resource) * FROM scored WHERE distance<1 ORDER BY resource,distance,id
 ), diversified AS (
  SELECT *,row_number() OVER (PARTITION BY document ORDER BY distance,id) AS within_doc
  FROM best
 ), top_hits AS (
  SELECT id,distance,(count(*) OVER ()>50 OR EXISTS(SELECT FROM diversified WHERE within_doc>3)) AS limited
  FROM diversified WHERE within_doc<=3 ORDER BY distance,id LIMIT 50
 )
 SELECT s.id,s.distance,p.citation,p.document,p.body,s.limited
 FROM top_hits s JOIN permitted p USING(id) ORDER BY s.distance,s.id
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.context_semantic_rows OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.context_semantic_rows FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.context_semantic_rows TO lake_control;

CREATE OR REPLACE FUNCTION lake.context_semantic(ws uuid,pins jsonb,kinds text[],tags text[],q public.vector)
RETURNS TABLE(hit uuid,distance float8)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
 SELECT r.hit,r.distance FROM lake.context_semantic_rows(ws,pins,kinds,tags,q) r
 ORDER BY r.distance,r.hit
$$;
