-- Only this projection is exposed. Both endpoint versions, the asserting field
-- and every alias component must survive read_resource in this same snapshot.
CREATE FUNCTION lake.graph_snapshot(ws uuid, personal boolean)
RETURNS TABLE(item jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH visible AS MATERIALIZED (
 SELECT g.tenant_id,g.source_id,g.epoch,g.resource_id,g.version_id,g.extractor,g.locator,r.kind,
        v.fields,d.document_id,d.title,h.revision
 FROM lake.graph_versions g JOIN lake.resources r USING(tenant_id,source_id,epoch,resource_id)
 JOIN lake.heads h USING(tenant_id,source_id,epoch)
 LEFT JOIN lake.documents d USING(tenant_id,source_id)
 CROSS JOIN LATERAL lake.read_resource(coalesce(d.document_id,ws),g.source_id,g.epoch,g.resource_id,NULL) v
 WHERE g.active AND v.version_id=g.version_id
 AND (d.document_id IS NULL OR (personal AND NOT d.deleted AND d.owner_id=current_setting('lake.actor_id')::uuid))
 AND NOT EXISTS(SELECT FROM lake.source_epochs e WHERE e.tenant_id=g.tenant_id AND e.source_id=g.source_id AND e.epoch>g.epoch)
 ), docs AS (
 SELECT DISTINCT document_id,source_id,epoch,revision,title FROM visible WHERE document_id IS NOT NULL
 ), allowed AS (
 SELECT f.*, a.document_id IS NOT NULL private, a.extractor
 FROM lake.graph_resolution f JOIN visible a USING(tenant_id,source_id,epoch,resource_id,version_id)
 WHERE a.fields ?& f.required
 )
 SELECT jsonb_build_object('id',resource_id,'kind',kind,'label',left(CASE WHEN kind='field' THEN concat_ws('.',fields->>'name',fields->>'element') ELSE coalesce(fields->>'name',fields->>'heading',fields->>'label') END,256),'source',source_id,'epoch',epoch::text,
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
 'targetVersion',coalesce(b.version_id::text,d.revision::text),'extractor',f.extractor,'confidence',1,'proof',f.proof)
 ELSE jsonb_build_object('incomplete',true,'owner',f.resource_id,'locator',f.locator,
 'reason',CASE WHEN f.namespace='diagnostic' THEN f.term ELSE 'unresolved' END) END
 FROM allowed f LEFT JOIN visible b ON (b.source_id,b.resource_id,b.version_id)=(f.target_source,f.dst,f.target_version)
 LEFT JOIN docs d ON d.document_id=f.dst AND d.source_id=f.target_source AND f.namespace='file'
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.graph_snapshot OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.graph_snapshot FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.graph_snapshot TO lake_control,lake_api;
