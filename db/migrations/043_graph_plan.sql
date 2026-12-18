-- Estimate the reader projection independently. With a single source the
-- planner otherwise assumes one visible record and repeatedly scans every
-- inherited field for each assertion. Keep both projections statement-local.
CREATE FUNCTION lake.visible_graph_nodes(ws uuid,personal boolean)
RETURNS TABLE(tenant_id uuid,source_id uuid,epoch bigint,resource_id uuid,version_id uuid,
 extractor text,locator text,kind text,fields jsonb,document_id uuid,title text,revision bigint)
LANGUAGE sql STABLE SECURITY INVOKER ROWS 2000 SET search_path=pg_catalog AS $$

 SELECT g.tenant_id,g.source_id,g.epoch,g.resource_id,g.version_id,g.extractor,g.locator,r.kind,
        v.fields,d.document_id,d.title,h.revision
 FROM lake.graph_versions g JOIN lake.resources r USING(tenant_id,source_id,epoch,resource_id)
 JOIN lake.heads h USING(tenant_id,source_id,epoch)
 LEFT JOIN lake.documents d USING(tenant_id,source_id)
 CROSS JOIN LATERAL lake.read_resource(coalesce(d.document_id,ws),g.source_id,g.epoch,g.resource_id,NULL) v
 WHERE g.active AND v.version_id=g.version_id
 AND (d.document_id IS NULL OR (personal AND NOT d.deleted AND d.owner_id=current_setting('lake.actor_id')::uuid))
 AND NOT EXISTS(SELECT FROM lake.source_epochs e WHERE e.tenant_id=g.tenant_id AND e.source_id=g.source_id AND e.epoch>g.epoch)
$$;
REVOKE ALL ON FUNCTION lake.visible_graph_nodes FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.visible_graph_nodes TO lake_reader;

-- Only this projection is exposed. Both endpoint versions, the asserting field
-- and every alias component must survive read_resource in this same snapshot.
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
 a.reverse,a.private,a.locator,a.extractor,a.term,coalesce(i.candidates,a.matches) matches,
 coalesce(i.dst,a.dst) dst,coalesce(i.target_version,a.target_version) target_version,
 CASE WHEN i.dst IS NOT NULL THEN a.source_id ELSE a.target_source END target_source,
 CASE WHEN i.dst IS NOT NULL THEN '["name","element"]'::jsonb ELSE a.target_fields END target_fields,i.deps
 FROM allowed a LEFT JOIN inherited i USING(source_id,epoch,version_id,proof)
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
 'targetVersion',coalesce(b.version_id::text,d.revision::text),'extractor',f.extractor,'confidence',1,'proof',f.proof,'inheritance',coalesce(f.deps,'[]'::jsonb))
 ELSE jsonb_build_object('incomplete',true,'owner',f.resource_id,'locator',f.locator,
 'reason',CASE WHEN f.namespace='diagnostic' THEN f.term ELSE 'unresolved' END) END
 FROM resolved f LEFT JOIN visible b ON (b.source_id,b.resource_id,b.version_id)=(f.target_source,f.dst,f.target_version)
 LEFT JOIN docs d ON d.document_id=f.dst AND d.source_id=f.target_source AND f.namespace='file'
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.graph_snapshot OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.graph_snapshot FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.graph_snapshot TO lake_control,lake_api;
