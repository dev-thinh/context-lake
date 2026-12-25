-- Collect candidate IDs only. project_slice still checks all pinned declarations,
-- including hidden duplicates, before returning assertions. Include every section
-- when a document can participate so filename ambiguity remains snapshot-wide.
CREATE OR REPLACE FUNCTION lake.graph_window(ws uuid,pins jsonb,roots text[],hops integer,target text)
RETURNS TABLE(item jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path=pg_catalog SET jit=off AS $$
DECLARE frontier uuid[]; seen uuid[]:='{}'; picked uuid[]; tables uuid[]; docs uuid[];
BEGIN
 IF hops NOT BETWEEN 0 AND 16 OR roots IS NULL OR hops IS NULL THEN RETURN; END IF;
 IF NOT EXISTS(SELECT FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint)
   WHERE EXISTS(SELECT FROM lake.documents d WHERE d.source_id=p.source_id)
      OR EXISTS(SELECT FROM lake.graph_refs f WHERE (f.source_id,f.epoch)=(p.source_id,p.epoch)
        AND (namespace<>'local' OR term LIKE 'field/%' OR relation='extends')))
 THEN RETURN QUERY SELECT * FROM lake.simple_graph_window(ws,pins,roots,hops,target); RETURN; END IF;

 SELECT ARRAY(SELECT x::uuid FROM unnest(roots) x WHERE x ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') INTO frontier;
 WITH scope AS (SELECT * FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)),
 files AS (SELECT p.*,d.document_id FROM scope p JOIN lake.documents d USING(source_id)),
 sections AS (
   SELECT v.resource_id,f.document_id FROM files f JOIN lake.resource_versions v USING(source_id,epoch)
   WHERE v.state='live' AND v.valid_from<=f.published_revision AND (v.valid_to IS NULL OR v.valid_to>f.published_revision)
 )
 SELECT ARRAY(SELECT resource_id FROM sections WHERE
   EXISTS(SELECT FROM sections WHERE resource_id=ANY(frontier) OR document_id=ANY(frontier)
     OR resource_id::text=target OR document_id::text=target)
   OR EXISTS(SELECT FROM files JOIN lake.graph_mappings m USING(source_id,epoch)
     JOIN scope t ON (m.target_source,m.target_epoch)=(t.source_id,t.epoch))
   LIMIT 20001) INTO docs;

 -- A mapped section can refer to a non-local target. Seed both endpoints,
 -- leaving approval, uniqueness and access checks to the projection.
 IF cardinality(docs)>0 THEN
   SELECT frontier||docs||ARRAY(
     SELECT DISTINCT t.resource_id FROM lake.graph_refs f
     JOIN lake.graph_mappings m USING(tenant_id,source_id,epoch)
     JOIN lake.graph_terms t ON (t.tenant_id,t.source_id,t.epoch,t.term)=(m.tenant_id,m.target_source,m.target_epoch,f.term)
     JOIN jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)
       ON (p.source_id,p.epoch)=(t.source_id,t.epoch)
     WHERE f.resource_id=ANY(docs) AND f.namespace IN ('mapped',t.source_id::text) LIMIT 20001
   ) INTO frontier;
 END IF;
 SELECT ARRAY(SELECT DISTINCT t.resource_id FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)
    JOIN lake.graph_terms t USING(source_id,epoch)
    JOIN lake.resource_versions v USING(tenant_id,source_id,epoch,resource_id,version_id)
    WHERE t.term LIKE 'table/%' AND v.state='live' AND v.valid_from<=p.published_revision
      AND (v.valid_to IS NULL OR v.valid_to>p.published_revision) LIMIT 20001) INTO tables;
 -- The extra boundary is needed for depth reporting.
 FOR step IN 0..hops LOOP
   EXIT WHEN cardinality(frontier)=0;
   seen:=seen||frontier;
   WITH live AS NOT MATERIALIZED (
     SELECT v.tenant_id,v.source_id,v.epoch,v.resource_id,v.version_id
     FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)
     JOIN lake.resource_versions v USING(source_id,epoch)
     WHERE v.state='live' AND v.valid_from<=p.published_revision AND (v.valid_to IS NULL OR v.valid_to>p.published_revision)
   ), candidates AS (
     SELECT e.tenant_id,e.source_id,e.epoch,e.resource_id a,e.version_id av,e.target_id b,e.target_version bv
       FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint)
       JOIN lake.local_edges e USING(source_id,epoch)
       WHERE e.resource_id=ANY(frontier) OR e.target_id=ANY(frontier)
     UNION ALL
     SELECT f.tenant_id,f.source_id,f.epoch,f.resource_id,f.version_id,d.resource_id,d.version_id
       FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint)
       JOIN lake.graph_refs f USING(source_id,epoch)
       JOIN lake.graph_terms d USING(tenant_id,source_id,epoch)
       WHERE f.namespace='local' AND f.term LIKE 'field/%' AND d.term LIKE 'field/%'
         AND (f.resource_id=ANY(frontier) OR d.resource_id=ANY(frontier))
         AND split_part(f.term,'.',2)=split_part(d.term,'.',2)
   ), neighbors AS (
     SELECT CASE WHEN a=ANY(frontier) THEN b ELSE a END neighbor FROM candidates c
     JOIN live x ON (x.tenant_id,x.source_id,x.epoch,x.resource_id,x.version_id)=(c.tenant_id,c.source_id,c.epoch,a,av)
     JOIN live y ON (y.tenant_id,y.source_id,y.epoch,y.resource_id,y.version_id)=(c.tenant_id,c.source_id,c.epoch,b,bv)
   )
   SELECT ARRAY(SELECT DISTINCT neighbor FROM neighbors WHERE NOT neighbor=ANY(seen) LIMIT 20001) INTO frontier;
   IF cardinality(seen)+cardinality(frontier)+cardinality(tables)>20000 THEN
     RETURN QUERY SELECT * FROM lake.context_graph(ws,pins); RETURN;
   END IF;
 END LOOP;
 picked:=seen||frontier;
 IF target ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN picked:=array_append(picked,target::uuid); END IF;
 RETURN QUERY SELECT g.item FROM lake.project_slice(ws,pins,picked||tables) g
 WHERE (g.item->>'id')::uuid=ANY(picked) OR (g.item->>'owner')::uuid=ANY(seen)
    OR (g.item->>'from')::uuid=ANY(seen) OR (g.item->>'to')::uuid=ANY(seen)
    OR g.item->>'kind'='document';
END $$;
