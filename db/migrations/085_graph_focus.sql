-- A suffix is only a candidate key. Resolve nearest definitions against the entire
-- pinned inventory before requiring readable endpoints, receivers and ancestry.
CREATE INDEX graph_field_incoming ON lake.graph_refs(source_id,epoch,(split_part(term,'.',2)),resource_id)
 WHERE namespace='local' AND term LIKE 'field/%';
CREATE INDEX graph_field_definitions ON lake.graph_terms(source_id,epoch,(split_part(term,'.',2)),resource_id)
 WHERE term LIKE 'field/%';
CREATE INDEX graph_named_nodes ON lake.graph_terms(source_id,epoch,term) INCLUDE(resource_id,version_id);
CREATE INDEX graph_outgoing ON lake.graph_refs(source_id,epoch,resource_id) INCLUDE(relation);

-- Same projection as 080, with scoped_nodes and only selected assertion owners.
CREATE FUNCTION lake.project_slice(ws uuid, pins jsonb, picked uuid[])
RETURNS TABLE(item jsonb) LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog SET jit=off SET enable_nestloop=off AS $$
 WITH RECURSIVE visible AS MATERIALIZED (
 SELECT * FROM lake.scoped_nodes(ws,pins,picked,NULL)
 ), inventory AS MATERIALIZED (
 SELECT v.tenant_id,v.source_id,v.epoch,v.resource_id,v.version_id
 FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)
 JOIN lake.resource_versions v USING(source_id,epoch)
 WHERE v.state='live' AND v.valid_from<=p.published_revision AND (v.valid_to IS NULL OR v.valid_to>p.published_revision)
 ), historical_docs AS (
 SELECT DISTINCT v.tenant_id,v.document_id,d.owner_id,v.source_id,v.filename FROM visible v
 JOIN lake.documents d USING(tenant_id,source_id,document_id)
 ), external_resolution AS (
 SELECT f.*, c.matches,c.dst,c.target_version,c.target_fields,c.target_source,
 CASE WHEN c.matches=0 THEN 'unresolved' WHEN c.matches=1 THEN 'resolved' ELSE 'ambiguous' END AS state
 FROM lake.graph_refs f JOIN visible g USING(tenant_id,source_id,epoch,resource_id,version_id)
 LEFT JOIN lake.documents owner_doc USING(tenant_id,source_id)
 CROSS JOIN LATERAL (
   SELECT count(*) matches,(array_agg(x.dst))[1] dst,(array_agg(x.ver))[1] target_version,
          (jsonb_agg(x.required)->0) target_fields,(array_agg(x.source_id))[1] target_source
   FROM (
     SELECT t.resource_id dst,t.version_id ver,t.required,t.source_id
     FROM lake.graph_terms t JOIN inventory a USING(tenant_id,source_id,epoch,resource_id,version_id)
     WHERE t.tenant_id=f.tenant_id AND t.term=f.term
       AND NOT EXISTS(SELECT FROM lake.source_epochs e WHERE e.tenant_id=t.tenant_id AND e.source_id=t.source_id AND e.epoch>t.epoch) AND (
       (f.namespace='local' AND (t.source_id,t.epoch)=(f.source_id,f.epoch))
       OR (f.namespace IN ('mapped',t.source_id::text) AND EXISTS (
         SELECT FROM lake.graph_mappings m WHERE (m.tenant_id,m.source_id,m.epoch,m.target_source,m.target_epoch)
         =(f.tenant_id,f.source_id,f.epoch,t.source_id,t.epoch)))
     )
     UNION ALL
     SELECT d.document_id,NULL::uuid,'{}'::text[],d.source_id FROM historical_docs d
     WHERE f.namespace='file' AND d.tenant_id=f.tenant_id AND d.owner_id=owner_doc.owner_id
       AND d.filename=f.term
     LIMIT 2
   ) x
 ) c
 WHERE f.namespace<>'local'

 ), matches AS (
 -- Count before applying visibility. A hidden second match is still ambiguous.
 SELECT e.tenant_id,e.source_id,e.epoch,e.resource_id,e.version_id,e.proof,count(*) n,
   (array_agg(e.target_id))[1] dst,(array_agg(e.target_version))[1] ver,
   (jsonb_agg(e.target_fields)->0) required
 FROM lake.local_edges e
 JOIN visible src USING(tenant_id,source_id,epoch,resource_id,version_id)
 JOIN inventory dst ON (dst.tenant_id,dst.source_id,dst.epoch,dst.resource_id,dst.version_id)
    =(e.tenant_id,e.source_id,e.epoch,e.target_id,e.target_version)
 WHERE NOT EXISTS(SELECT FROM lake.source_epochs newer WHERE newer.tenant_id=e.tenant_id
    AND newer.source_id=e.source_id AND newer.epoch>e.epoch)
 GROUP BY 1,2,3,4,5,6
 ), resolution AS (
 SELECT * FROM external_resolution
 UNION ALL
 SELECT f.*,coalesce(m.n,0),m.dst,m.ver,m.required,f.source_id,
   CASE WHEN m.n IS NULL THEN 'unresolved' WHEN m.n=1 THEN 'resolved' ELSE 'ambiguous' END
 FROM lake.graph_refs f JOIN visible g USING(tenant_id,source_id,epoch,resource_id,version_id)
 LEFT JOIN matches m USING(tenant_id,source_id,epoch,resource_id,version_id,proof)
 WHERE f.namespace='local'
 ), docs AS (
 SELECT DISTINCT document_id,source_id,epoch,revision,title FROM visible WHERE document_id IS NOT NULL
 ), allowed AS (
 SELECT f.*, a.document_id IS NOT NULL private, a.extractor
 FROM resolution f JOIN visible a USING(tenant_id,source_id,epoch,resource_id,version_id)
 WHERE a.fields ?& f.required
 ), names AS MATERIALIZED (
 SELECT t.source_id,t.epoch,t.term,t.resource_id,t.version_id,
        count(*) OVER(PARTITION BY t.tenant_id,t.source_id,t.epoch,t.term) AS candidates
 FROM lake.graph_terms t JOIN inventory g USING(tenant_id,source_id,epoch,resource_id,version_id)
 WHERE (t.term LIKE 'table/%' OR t.term LIKE 'field/%')
 ), receivers AS MATERIALIZED (
 SELECT n.source_id,n.epoch,n.term,n.resource_id,n.version_id
 FROM names n JOIN visible v USING(source_id,epoch,resource_id,version_id)
 WHERE n.candidates=1 AND n.term LIKE 'table/%' AND v.fields ? 'name'
 ), parents AS MATERIALIZED (
 SELECT a.source_id,a.epoch,substring(c.term from 7) child,substring(p.term from 7) parent,
        jsonb_build_object('child',a.resource_id,'version',a.version_id,'parent',b.resource_id,
          'parentVersion',b.version_id,'locator',a.locator) dependency
 FROM allowed a JOIN visible b ON (b.source_id,b.epoch,b.resource_id,b.version_id)=(a.source_id,a.epoch,a.dst,a.target_version)
 JOIN visible v ON (v.source_id,v.epoch,v.resource_id,v.version_id)=(a.source_id,a.epoch,a.resource_id,a.version_id)
 JOIN names c ON c.version_id=v.version_id AND c.term LIKE 'table/%' AND c.candidates=1
 JOIN names p ON p.version_id=b.version_id AND p.term LIKE 'table/%' AND p.candidates=1
 WHERE a.relation='extends' AND a.matches=1 AND a.namespace='local'
 AND v.fields ? 'name' AND b.fields ? 'name' AND b.fields ?& ARRAY(SELECT jsonb_array_elements_text(a.target_fields))
 ), ancestry AS (
 SELECT source_id,epoch,child,parent,ARRAY[child,parent] seen,jsonb_build_array(dependency) deps
 FROM parents WHERE child<>parent
 UNION ALL
 SELECT h.source_id,h.epoch,h.child,p.parent,h.seen||p.parent,h.deps||p.dependency
 FROM ancestry h JOIN parents p ON (p.source_id,p.epoch,p.child)=(h.source_id,h.epoch,h.parent)
 WHERE cardinality(h.seen)<=16 AND NOT p.parent=ANY(h.seen)
 ), inherited AS MATERIALIZED (
 -- Choose the nearest declaration in the full inventory before checking its
 -- field permissions. A hidden override must never fall through to a parent.
 SELECT DISTINCT ON (a.source_id,a.epoch,a.version_id,a.proof) a.source_id,a.epoch,a.version_id,a.proof,
   n.resource_id dst,n.version_id target_version,n.candidates,h.deps
 FROM allowed a JOIN ancestry h ON h.source_id=a.source_id AND h.epoch=a.epoch
 AND split_part(a.term,'.',1)='field/'||h.child
 JOIN names n ON n.source_id=a.source_id AND n.epoch=a.epoch AND n.term='field/'||h.parent||'.'||split_part(a.term,'.',2)
 WHERE a.matches=0 AND a.namespace='local' AND a.term ~ '^field/[[:alnum:]_]+[.][[:alnum:]_]+$'
 ORDER BY a.source_id,a.epoch,a.version_id,a.proof,cardinality(h.seen)
 ), resolved AS (
 SELECT a.resource_id,a.version_id,a.source_id,a.epoch,a.relation,a.method,a.required,a.proof,a.namespace,
 a.reverse,a.private,a.locator,a.extractor,a.term,
 CASE WHEN a.method='ast' AND a.term LIKE 'field/%' AND t.resource_id IS NULL THEN 0
      ELSE coalesce(i.candidates,a.matches) END matches,
 CASE WHEN t.resource_id IS NOT NULL THEN jsonb_build_object('id',t.resource_id,'version',t.version_id) END receiver,
 coalesce(i.dst,a.dst) dst,coalesce(i.target_version,a.target_version) target_version,
 CASE WHEN i.dst IS NOT NULL THEN a.source_id ELSE a.target_source END target_source,
 CASE WHEN i.dst IS NOT NULL THEN '["name","element"]'::jsonb ELSE a.target_fields END target_fields,i.deps
 FROM allowed a LEFT JOIN inherited i USING(source_id,epoch,version_id,proof)
 LEFT JOIN receivers t ON a.method='ast' AND a.term LIKE 'field/%' AND (t.source_id,t.epoch)=(a.source_id,a.epoch)
 AND t.term='table/'||split_part(substr(a.term,7),'.',1)
 )
 SELECT jsonb_build_object('id',resource_id,'observedAt',observed_at,'kind',kind,'active',case when fields->>'active' in ('true','false') then (fields->>'active')::boolean end,'label',left(CASE WHEN kind='field' THEN concat_ws('.',fields->>'name',fields->>'element') ELSE coalesce(nullif(fields->>'name',''),fields->>'short_description',fields->>'field',fields->>'heading',fields->>'label',fields->>'title') END,256),'source',source_id,'epoch',epoch::text,
 'version',version_id,'revision',revision::text,'private',document_id IS NOT NULL) FROM visible
 UNION ALL
 SELECT jsonb_build_object('id',document_id,'kind','document','label',title,'source',source_id,'epoch',epoch::text,
 'version',revision::text,'revision',revision::text,'private',true) FROM docs
 UNION ALL
 SELECT jsonb_build_object('from',document_id,'to',resource_id,'relation','contains','private',true,
 'method','structure','locator',locator,'owner',resource_id,'version',version_id,'extractor',extractor,
 'targetVersion',version_id::text,'confidence',1) FROM visible
 WHERE document_id IS NOT NULL AND fields ? 'location'
 UNION ALL
 SELECT CASE WHEN f.matches=1 AND (d.document_id IS NOT NULL OR b.fields ?& ARRAY(SELECT jsonb_array_elements_text(f.target_fields)))
 THEN jsonb_build_object('from',CASE WHEN f.reverse THEN f.dst ELSE f.resource_id END,
 'to',CASE WHEN f.reverse THEN f.resource_id ELSE f.dst END,'relation',f.relation,'private',f.private,
 'method',f.method,'locator',f.locator,'owner',f.resource_id,'version',f.version_id,
 'targetVersion',coalesce(b.version_id::text,d.revision::text),'extractor',f.extractor,'confidence',1,'proof',f.proof,'receiver',f.receiver,'inheritance',coalesce(f.deps,'[]'::jsonb))
 ELSE jsonb_build_object('incomplete',true,'owner',f.resource_id,'locator',f.locator,
 'reason',CASE WHEN f.namespace='diagnostic' THEN f.term ELSE 'unresolved' END) END
 FROM resolved f LEFT JOIN visible b ON (b.source_id,b.resource_id,b.version_id)=(f.target_source,f.dst,f.target_version)
 LEFT JOIN docs d ON d.document_id=f.dst AND d.source_id=f.target_source AND f.namespace='file'
$$;

GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.project_slice OWNER TO lake_reader;
REVOKE ALL ON FUNCTION lake.project_slice FROM PUBLIC;
ALTER FUNCTION lake.graph_window RENAME TO simple_graph_window;
REVOKE ALL ON FUNCTION lake.simple_graph_window FROM lake_control;

CREATE FUNCTION lake.graph_window(ws uuid,pins jsonb,roots text[],hops integer,target text)
RETURNS TABLE(item jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path=pg_catalog SET jit=off AS $$
DECLARE frontier uuid[]; seen uuid[]:='{}'; picked uuid[]; tables uuid[];
BEGIN
 IF hops NOT BETWEEN 0 AND 16 OR roots IS NULL OR hops IS NULL OR EXISTS(
  SELECT FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint)
  WHERE EXISTS(SELECT FROM lake.documents d WHERE d.source_id=p.source_id)
  OR EXISTS(SELECT FROM lake.graph_refs f WHERE f.source_id=p.source_id AND f.epoch=p.epoch
    AND f.namespace NOT IN ('local','diagnostic'))
 ) THEN RETURN QUERY SELECT * FROM lake.context_graph(ws,pins); RETURN; END IF;
 IF NOT EXISTS(SELECT FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint)
   JOIN lake.graph_refs f USING(source_id,epoch)
   WHERE namespace<>'local' OR term LIKE 'field/%' OR relation='extends')
 THEN RETURN QUERY SELECT * FROM lake.simple_graph_window(ws,pins,roots,hops,target); RETURN; END IF;
 SELECT ARRAY(SELECT DISTINCT t.resource_id FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint)
    JOIN lake.graph_terms t USING(source_id,epoch) WHERE t.term LIKE 'table/%' LIMIT 20001) INTO tables;
 SELECT ARRAY(SELECT x::uuid FROM unnest(roots) x WHERE x ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$') INTO frontier;
 FOR step IN 0..hops LOOP
   EXIT WHEN cardinality(frontier)=0;
   seen:=seen||frontier;
   SELECT ARRAY(
     SELECT DISTINCT neighbor FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint)
     CROSS JOIN LATERAL (
       SELECT e.target_id neighbor FROM lake.local_edges e WHERE e.source_id=p.source_id AND e.epoch=p.epoch AND e.resource_id=ANY(frontier)
       UNION ALL
       SELECT e.resource_id FROM lake.local_edges e WHERE e.source_id=p.source_id AND e.epoch=p.epoch AND e.target_id=ANY(frontier)
       UNION ALL
       SELECT d.resource_id FROM lake.graph_refs f JOIN lake.graph_terms d USING(source_id,epoch)
        WHERE f.source_id=p.source_id AND f.epoch=p.epoch AND f.namespace='local'
          AND f.term LIKE 'field/%' AND d.term LIKE 'field/%' AND f.resource_id=ANY(frontier)
          AND split_part(f.term,'.',2)=split_part(d.term,'.',2)
       UNION ALL
       SELECT f.resource_id FROM lake.graph_terms d JOIN lake.graph_refs f USING(source_id,epoch)
        WHERE d.source_id=p.source_id AND d.epoch=p.epoch AND f.namespace='local'
          AND f.term LIKE 'field/%' AND d.term LIKE 'field/%' AND d.resource_id=ANY(frontier)
          AND split_part(f.term,'.',2)=split_part(d.term,'.',2)
     ) candidates WHERE NOT neighbor=ANY(seen) LIMIT 20001
   ) INTO frontier;
   IF cardinality(seen)+cardinality(frontier)+cardinality(tables)>20000 THEN
     RETURN QUERY SELECT * FROM lake.context_graph(ws,pins); RETURN;
   END IF;
 END LOOP;
 picked:=seen||frontier;
 IF target ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN picked:=array_append(picked,target::uuid); END IF;
 RETURN QUERY SELECT g.item FROM lake.project_slice(ws,pins,picked||tables) g
 WHERE (g.item->>'id')::uuid=ANY(picked) OR (g.item->>'owner')::uuid=ANY(seen)
    OR (g.item->>'from')::uuid=ANY(seen) OR (g.item->>'to')::uuid=ANY(seen);
END $$;
ALTER FUNCTION lake.graph_window OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.graph_window FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.graph_window TO lake_control;
