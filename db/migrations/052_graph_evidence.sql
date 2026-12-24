-- Superseded epochs cannot compete with current targets. Resolve the receiver
-- table as well as the dictionary field before accepting an AST assertion.
CREATE OR REPLACE VIEW lake.graph_resolution WITH (security_invoker=true) AS
 SELECT f.*, c.matches,c.dst,c.target_version,c.target_fields,c.target_source,
 CASE WHEN c.matches=0 THEN 'unresolved' WHEN c.matches=1 THEN 'resolved' ELSE 'ambiguous' END AS state
 FROM lake.graph_refs f JOIN lake.graph_versions g USING(tenant_id,source_id,epoch,resource_id,version_id)
 LEFT JOIN lake.documents owner_doc USING(tenant_id,source_id)
 CROSS JOIN LATERAL (
   SELECT count(*) matches,(array_agg(x.dst))[1] dst,(array_agg(x.ver))[1] target_version,
          (jsonb_agg(x.required)->0) target_fields,(array_agg(x.source_id))[1] target_source
   FROM (
     SELECT t.resource_id dst,t.version_id ver,t.required,t.source_id
     FROM lake.graph_terms t JOIN lake.graph_versions a USING(tenant_id,source_id,epoch,resource_id,version_id)
     WHERE t.tenant_id=f.tenant_id AND a.active AND t.term=f.term
       AND NOT EXISTS(SELECT FROM lake.source_epochs e WHERE e.tenant_id=t.tenant_id AND e.source_id=t.source_id AND e.epoch>t.epoch) AND (
       (f.namespace='local' AND (t.source_id,t.epoch)=(f.source_id,f.epoch))
       OR (f.namespace IN ('mapped',t.source_id::text) AND EXISTS (
         SELECT FROM lake.graph_mappings m WHERE (m.tenant_id,m.source_id,m.epoch,m.target_source,m.target_epoch)
         =(f.tenant_id,f.source_id,f.epoch,t.source_id,t.epoch)))
     )
     UNION ALL
     SELECT d.document_id,NULL::uuid,'{}'::text[],d.source_id FROM lake.documents d
     WHERE f.namespace='file' AND d.tenant_id=f.tenant_id AND d.owner_id=owner_doc.owner_id
       AND NOT d.deleted AND d.revision>0 AND d.filename=f.term
     LIMIT 2
   ) x
 ) c
 WHERE g.active;
GRANT SELECT ON lake.graph_resolution TO lake_reader,lake_worker;


CREATE OR REPLACE FUNCTION lake.graph_snapshot(ws uuid, personal boolean)
RETURNS TABLE(item jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE visible AS MATERIALIZED (
 SELECT * FROM lake.visible_graph_nodes(ws,personal)
 ), docs AS (
 SELECT DISTINCT document_id,source_id,epoch,revision,title FROM visible WHERE document_id IS NOT NULL
 ), allowed AS (
 SELECT f.*, a.document_id IS NOT NULL private, a.extractor
 FROM lake.graph_resolution f JOIN visible a USING(tenant_id,source_id,epoch,resource_id,version_id)
 WHERE a.fields ?& f.required
 ), names AS MATERIALIZED (
 SELECT t.source_id,t.epoch,t.term,t.resource_id,t.version_id,
        count(*) OVER(PARTITION BY t.tenant_id,t.source_id,t.epoch,t.term) AS candidates
 FROM lake.graph_terms t JOIN lake.graph_versions g USING(tenant_id,source_id,epoch,resource_id,version_id)
 WHERE g.active AND (t.term LIKE 'table/%' OR t.term LIKE 'field/%')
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
 SELECT jsonb_build_object('id',resource_id,'kind',kind,'active',case when fields->>'active' in ('true','false') then (fields->>'active')::boolean end,'label',left(CASE WHEN kind='field' THEN concat_ws('.',fields->>'name',fields->>'element') ELSE coalesce(nullif(fields->>'name',''),fields->>'short_description',fields->>'field',fields->>'heading',fields->>'label') END,256),'source',source_id,'epoch',epoch::text,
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
 UNION ALL
 -- Only signal a coverage gap on sources already visible to this actor.
 SELECT jsonb_build_object('incomplete',true,'owner',min(v.resource_id::text),
   'locator','source','reason','coverage')
 FROM visible v WHERE EXISTS(SELECT FROM lake.streams s
   JOIN lake.sync_parts p USING(tenant_id,source_id,epoch,fingerprint)
   WHERE (s.tenant_id,s.source_id,s.epoch)=(v.tenant_id,v.source_id,v.epoch)
   AND p.coverage<>'complete')
 GROUP BY v.source_id
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.graph_snapshot OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.graph_snapshot FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.graph_snapshot TO lake_control,lake_api;
