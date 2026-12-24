-- Local structural graphs can be read directly from both adjacency indexes.
-- Use the full resolver for files, mapped, inherited and diagnostic references.
CREATE INDEX graph_complex_ref ON lake.graph_refs(tenant_id,source_id,epoch)
 WHERE namespace<>'local' OR term LIKE 'field/%' OR relation='extends';

CREATE FUNCTION lake.graph_window(ws uuid, pins jsonb, roots text[], hops integer, target text)
RETURNS TABLE(item jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path=pg_catalog SET jit=off AS $$
DECLARE
 frontier uuid[];
 seen uuid[] := '{}';
 touched uuid[];
BEGIN
 IF hops NOT BETWEEN 0 AND 16 OR roots IS NULL OR hops IS NULL OR EXISTS (
    SELECT FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint)
    WHERE EXISTS(SELECT FROM lake.documents d WHERE d.source_id=p.source_id)
       OR EXISTS(SELECT FROM lake.graph_refs f WHERE f.source_id=p.source_id AND f.epoch=p.epoch
         AND (f.namespace<>'local' OR f.term LIKE 'field/%' OR f.relation='extends'))
 ) THEN
   RETURN QUERY SELECT * FROM lake.context_graph(ws,pins);
   RETURN;
 END IF;

 SELECT ARRAY(SELECT id::uuid FROM unnest(roots) id
  WHERE id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') INTO frontier;
 -- Gather a superset only. No adjacency, path or candidate is returned
 -- until the final projection enforces both endpoint policies and proofs.
 FOR step IN 0..hops LOOP
   EXIT WHEN cardinality(frontier)=0;
   seen := seen || frontier;
   SELECT ARRAY(
    SELECT DISTINCT other FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint)
    CROSS JOIN LATERAL (
      SELECT target_id other FROM lake.local_edges e
      WHERE e.source_id=p.source_id AND e.epoch=p.epoch AND e.resource_id=ANY(frontier)
      UNION ALL
      SELECT resource_id FROM lake.local_edges e
      WHERE e.source_id=p.source_id AND e.epoch=p.epoch AND e.target_id=ANY(frontier)
    ) neighbors WHERE NOT other=ANY(seen) LIMIT 20001
   ) INTO frontier;
   IF cardinality(seen)+cardinality(frontier)>20000 THEN
     RETURN QUERY SELECT * FROM lake.context_graph(ws,pins);
     RETURN;
   END IF;
 END LOOP;
 touched := seen || frontier;
 IF target ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
   touched := array_append(touched,target::uuid);
 END IF;
 RETURN QUERY
 WITH visible AS MATERIALIZED (
   SELECT * FROM lake.scoped_nodes(ws,pins,touched,NULL)
 ), assertions AS (
   SELECT f.*,a.extractor,a.revision
   FROM visible a JOIN lake.graph_refs f USING(tenant_id,source_id,epoch,resource_id,version_id)
   WHERE a.fields ?& f.required
 ), resolved AS (
   SELECT f.*,m.dst,m.ver,m.required_fields,m.matches
   FROM assertions f
   CROSS JOIN LATERAL (
     SELECT count(*) matches,(array_agg(c.target_id))[1] dst,(array_agg(c.target_version))[1] ver,
       (jsonb_agg(c.target_fields)->0) required_fields
     FROM (
       SELECT e.target_id,e.target_version,e.target_fields FROM lake.local_edges e
       JOIN lake.resource_versions v ON (v.tenant_id,v.source_id,v.epoch,v.resource_id,v.version_id)=
          (e.tenant_id,e.source_id,e.epoch,e.target_id,e.target_version)
       WHERE (e.tenant_id,e.source_id,e.epoch,e.resource_id,e.version_id,e.proof)=
          (f.tenant_id,f.source_id,f.epoch,f.resource_id,f.version_id,f.proof)
         AND v.state='live' AND v.valid_from<=f.revision AND (v.valid_to IS NULL OR v.valid_to>f.revision)
       LIMIT 2
     ) c
   ) m
   WHERE f.resource_id=ANY(seen) OR m.dst=ANY(seen)
 )
 SELECT jsonb_build_object('id',resource_id,'observedAt',observed_at,'kind',kind,
   'active',case when fields->>'active' in ('true','false') then (fields->>'active')::boolean end,
   'label',left(CASE WHEN kind='field' THEN concat_ws('.',fields->>'name',fields->>'element')
     ELSE coalesce(nullif(fields->>'name',''),fields->>'short_description',fields->>'field',
         fields->>'heading',fields->>'label',fields->>'title') END,256),
   'source',source_id,'epoch',epoch::text,'version',version_id,'revision',revision::text,'private',false)
 FROM visible
 UNION ALL
 SELECT CASE WHEN f.matches=1 AND b.fields ?& ARRAY(SELECT jsonb_array_elements_text(f.required_fields))
 THEN jsonb_build_object('from',CASE WHEN f.reverse THEN f.dst ELSE f.resource_id END,
   'to',CASE WHEN f.reverse THEN f.resource_id ELSE f.dst END,'relation',f.relation,'private',false,
   'method',f.method,'locator',f.locator,'owner',f.resource_id,'version',f.version_id,
   'targetVersion',b.version_id::text,'extractor',f.extractor,'confidence',1,'proof',f.proof,
   'receiver',NULL,'inheritance','[]'::jsonb)
 ELSE jsonb_build_object('incomplete',true,'owner',f.resource_id,'locator',f.locator,'reason','unresolved') END
 FROM resolved f LEFT JOIN visible b ON (b.source_id,b.epoch,b.resource_id,b.version_id)=
    (f.source_id,f.epoch,f.dst,f.ver);
END $$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.graph_window OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.graph_window FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.graph_window TO lake_control;
