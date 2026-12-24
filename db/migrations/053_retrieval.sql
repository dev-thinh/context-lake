-- Request-local pins contain only a checksum over this actor's projection.
-- A new publication, field revocation or vector switch invalidates pagination.
CREATE FUNCTION lake.retrieval_pin(ws uuid,personal boolean,model text)
RETURNS TABLE(pin text, available boolean, missing boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH visible AS MATERIALIZED (
   SELECT n.tenant_id,n.source_id,n.epoch,n.revision,n.version_id,c.occurrence_id,
          e.enrichment_revision,e.profile,c.field_name=ANY(e.fields) eligible
   FROM lake.visible_graph_nodes(ws,personal) n
   JOIN lake.chunks c USING(tenant_id,source_id,epoch,resource_id,version_id)
   LEFT JOIN lake.enrichment e USING(tenant_id,source_id,epoch)
   WHERE n.fields ? c.field_name
 ), pins AS (
   SELECT v.*, CASE WHEN model IS NOT NULL AND v.profile=model AND v.eligible THEN EXISTS(
     SELECT FROM lake.current_vectors b WHERE (b.tenant_id,b.source_id,b.epoch,b.occurrence_id,b.profile)=
       (v.tenant_id,v.source_id,v.epoch,v.occurrence_id,model)) ELSE false END ready
   FROM visible v
 )
 SELECT encode(sha256(convert_to(jsonb_build_array(current_setting('lake.tenant_id'),current_setting('lake.actor_id'),
    ws,personal,model,jsonb_agg(to_jsonb(p) ORDER BY p.occurrence_id))::text,'UTF8')),'hex'),
    coalesce(bool_or(ready),false),coalesce(bool_or(eligible AND NOT ready),false)
 FROM pins p
$$;

-- Every branch consumes the same field-authorized, current occurrence set.
-- Return distances, never the stored vectors or other readers' permissions.
CREATE FUNCTION lake.retrieval_rows(ws uuid,personal boolean,phrase text,expanded text,model text,embedding_query public.vector)
RETURNS TABLE(id uuid,resource uuid,source uuid,kind text,field text,citation jsonb,body text,
              exact boolean,alias boolean,lex real,distance float8,document uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH visible AS MATERIALIZED (
  SELECT n.tenant_id,n.source_id,n.epoch,n.resource_id,n.version_id,n.revision,n.kind,n.document_id,
   c.occurrence_id,c.field_name,c.body,c.locator,c.parent,c.start_offset,c.end_offset,c.parser,c.tokens,
   v.observed_at,v.native_version,
   (n.resource_id::text=phrase OR (r.external_id=phrase AND (NOT v.attributes ? 'sys_id' OR n.fields ? 'sys_id'))
     OR (c.field_name='sys_id' AND c.body=phrase)) exact,
   EXISTS(SELECT FROM lake.aliases a WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id,a.version_id,a.namespace)
      =(n.tenant_id,n.source_id,n.epoch,n.resource_id,n.version_id,c.field_name) AND a.alias_key=phrase) alias
  FROM lake.visible_graph_nodes(ws,personal) n
  JOIN lake.chunks c USING(tenant_id,source_id,epoch,resource_id,version_id)
  JOIN lake.resources r USING(tenant_id,source_id,epoch,resource_id)
  JOIN lake.resource_versions v USING(tenant_id,source_id,epoch,resource_id,version_id)
  WHERE n.fields ? c.field_name
 ), q AS (SELECT plainto_tsquery('simple',phrase) || plainto_tsquery('simple',expanded) term)
 SELECT a.occurrence_id,a.resource_id,a.source_id,a.kind,a.field_name,
   jsonb_build_object('id',a.occurrence_id,'resource',a.resource_id,'source',a.source_id,'kind',a.kind,
     'epoch',a.epoch::text,'revision',a.revision::text,'version',a.version_id,'field',a.field_name,
     'nativeRef',a.native_version,'observedAt',a.observed_at,'locator',a.locator,'parent',a.parent,
     'start',a.start_offset,'end',a.end_offset,'parser',a.parser),
   a.body,a.exact,a.alias,CASE WHEN a.tokens @@ q.term THEN ts_rank_cd(a.tokens,q.term) ELSE 0 END,
   CASE WHEN embedding_query IS NOT NULL AND b.profile=model AND public.vector_dims(b.embedding)=public.vector_dims(embedding_query)
     THEN b.embedding OPERATOR(public.<=>) embedding_query END,
   coalesce(a.document_id,a.resource_id)
 FROM visible a CROSS JOIN q LEFT JOIN lake.current_vectors b
 ON embedding_query IS NOT NULL AND b.profile=model AND
 (b.tenant_id,b.source_id,b.epoch,b.occurrence_id)=(a.tenant_id,a.source_id,a.epoch,a.occurrence_id)
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.retrieval_rows OWNER TO lake_reader;
ALTER FUNCTION lake.retrieval_pin OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.retrieval_pin,lake.retrieval_rows FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.retrieval_pin,lake.retrieval_rows TO lake_api,lake_control;
