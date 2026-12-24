-- Keep historical test profiles readable. The personal launcher only produces E5.
ALTER TABLE lake.enrichment DROP CONSTRAINT enrichment_profile_check,
 ADD CHECK(profile IN ('fake-v1','fake-v2','e5-small-int8-v1')),
 ADD COLUMN indexed_revision bigint,
 ADD COLUMN index_state text NOT NULL DEFAULT 'pending' CHECK(index_state IN ('pending','ready','failed','skipped')),
 ADD COLUMN checked_at timestamptz;
ALTER TABLE lake.embedding_jobs DROP CONSTRAINT embedding_jobs_check3,
 ADD CHECK(profile IN ('fake-v1','fake-v2','e5-small-int8-v1') AND
 public.vector_dims(embedding)=CASE profile WHEN 'fake-v1' THEN 64 WHEN 'fake-v2' THEN 96 ELSE 384 END);
ALTER TABLE lake.sources ADD COLUMN local_semantic boolean NOT NULL DEFAULT false;
GRANT UPDATE(local_semantic) ON lake.sources TO lake_control;
GRANT SELECT(indexed_revision,index_state) ON lake.enrichment TO lake_control;

-- Intersect with exactly the same snapshot, field permissions and filters as lexical search.
CREATE FUNCTION lake.context_semantic(ws uuid,pins jsonb,kinds text[],tags text[],q public.vector)
RETURNS TABLE(hit uuid,distance float8)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH permitted AS MATERIALIZED (
  SELECT r.id,v.embedding FROM lake.context_rows(ws,pins,null,null,null,kinds,tags) r
  JOIN lake.current_vectors v ON v.occurrence_id=r.id AND v.source_id=r.source
   AND v.epoch=(r.citation->>'epoch')::bigint
  JOIN lake.sources s USING(tenant_id,source_id)
  WHERE v.profile='e5-small-int8-v1' AND (s.provider='file' OR s.local_semantic)
   AND q IS NOT NULL AND public.vector_dims(q)=384
 )
 SELECT id,embedding OPERATOR(public.<=>) q FROM permitted ORDER BY 2,id LIMIT 50
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.context_semantic OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.context_semantic FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.context_semantic TO lake_control;
