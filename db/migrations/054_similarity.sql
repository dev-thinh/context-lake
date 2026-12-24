-- Optional suggestions stay outside the dependency graph. The source and target
-- must both have readable evidence under the requested model in this statement.
CREATE FUNCTION lake.similar_occurrences(ws uuid,personal boolean,model text,seed uuid)
RETURNS TABLE(origin jsonb,target jsonb,score float8)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH visible AS MATERIALIZED (
    SELECT r.id,r.resource,r.citation,v.embedding
    FROM lake.retrieval_rows(ws,personal,NULL,NULL,NULL,NULL) r
    JOIN lake.current_vectors v ON v.source_id=r.source AND v.epoch=(r.citation->>'epoch')::bigint
      AND v.occurrence_id=r.id AND v.profile=model
 ), candidates AS (
    SELECT a.citation origin,b.citation target,1-(a.embedding OPERATOR(public.<=>) b.embedding) score
    FROM visible a JOIN visible b ON a.resource<>b.resource WHERE a.id=seed
 )
 SELECT * FROM candidates WHERE score>=0.8 ORDER BY score DESC,target->>'id' LIMIT 20
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.similar_occurrences OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.similar_occurrences FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.similar_occurrences TO lake_control,lake_api;
