-- Evaluate input eligibility once per snapshot, not once per candidate pair.
CREATE OR REPLACE FUNCTION lake.context_semantic(ws uuid,pins jsonb,kinds text[],tags text[],q public.vector)
RETURNS TABLE(hit uuid,distance float8)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
 WITH eligible AS MATERIALIZED (
  SELECT i.tenant_id,i.source_id,i.epoch,i.occurrence_id,i.profile,i.reuse_domain,i.input_hash
  FROM lake.embedding_inputs i JOIN lake.sources s USING(tenant_id,source_id)
  WHERE i.profile='e5-small-int8-v1' AND (s.provider='file' OR s.local_semantic)
   AND q IS NOT NULL AND public.vector_dims(q)=384
   AND (i.source_id,i.epoch) IN (SELECT source_id,epoch FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint))
 ), candidates AS MATERIALIZED (
  SELECT i.source_id,i.epoch,i.occurrence_id,j.embedding FROM eligible i
  JOIN lake.vector_bindings b USING(tenant_id,source_id,epoch,occurrence_id)
  JOIN lake.embedding_jobs j USING(tenant_id,source_id,epoch,job_id,profile,reuse_domain,input_hash)
  WHERE j.state='done'
 ), permitted AS MATERIALIZED (
  SELECT r.id,v.embedding FROM lake.context_rows(ws,pins,null,null,null,kinds,tags) r
  JOIN candidates v ON v.occurrence_id=r.id AND v.source_id=r.source AND v.epoch=(r.citation->>'epoch')::bigint
 )
 SELECT id,embedding OPERATOR(public.<=>) q FROM permitted ORDER BY 2,id LIMIT 50
$$;
ALTER FUNCTION lake.context_semantic SET enable_nestloop=off;
