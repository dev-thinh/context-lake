-- Candidate IDs never cross the role boundary. Search indexes are only
-- prefilters. All hits still require a matching visible field on this pin.
CREATE INDEX external_lookup ON lake.resources(tenant_id,source_id,epoch,external_id);
CREATE INDEX alias_search_key ON lake.aliases(tenant_id,source_id,epoch,alias_key);
CREATE INDEX chunk_sys_id ON lake.chunks(tenant_id,source_id,epoch,md5(body)) WHERE field_name='sys_id';
CREATE INDEX resource_browse ON lake.resources(tenant_id,resource_id) INCLUDE(source_id,epoch,kind)
 WHERE retired_at IS NULL;

CREATE FUNCTION lake.lexical_ids(pins jsonb,phrase text,expanded text) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog SET jit=off AS $$
 WITH scope AS MATERIALIZED (
  SELECT * FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint)
 ), possible AS (
   SELECT c.resource_id FROM lake.chunks c JOIN scope USING(source_id,epoch)
   WHERE c.tokens @@ (plainto_tsquery('simple',phrase) || plainto_tsquery('simple',expanded))
   UNION ALL SELECT r.resource_id FROM lake.resources r JOIN scope USING(source_id,epoch)
   WHERE r.external_id=phrase
   UNION ALL SELECT a.resource_id FROM lake.aliases a JOIN scope USING(source_id,epoch)
   WHERE a.alias_key=phrase
   UNION ALL SELECT c.resource_id FROM lake.chunks c JOIN scope USING(source_id,epoch)
   WHERE c.field_name='sys_id' AND md5(c.body)=md5(phrase) AND c.body=phrase
   UNION ALL SELECT phrase::uuid WHERE phrase ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
 ), bounded AS (SELECT * FROM possible LIMIT 2049)
 SELECT CASE WHEN phrase IS NULL OR count(*)>2048 THEN NULL
             ELSE coalesce(array_agg(distinct resource_id),'{}') END FROM bounded
$$;

-- Reuse pinned field visibility for node-only requests without resolving every edge.
CREATE FUNCTION lake.context_lookup(ws uuid, pins jsonb,wanted text[])
RETURNS TABLE(item jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
 WITH keys AS (
 SELECT ARRAY(SELECT value::uuid FROM unnest(wanted) value
   WHERE value ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') ids
 ), visible AS MATERIALIZED (
 SELECT n.* FROM keys k CROSS JOIN LATERAL lake.scoped_nodes(ws,pins,k.ids,k.ids) n
 ), docs AS (
 SELECT DISTINCT document_id,source_id,epoch,revision,title FROM visible WHERE document_id IS NOT NULL
 )
 SELECT jsonb_build_object('id',resource_id,'observedAt',observed_at,'kind',kind,'active',case when fields->>'active' in ('true','false') then (fields->>'active')::boolean end,'label',left(CASE WHEN kind='field' THEN concat_ws('.',fields->>'name',fields->>'element') ELSE coalesce(nullif(fields->>'name',''),fields->>'short_description',fields->>'field',fields->>'heading',fields->>'label',fields->>'title') END,256),'source',source_id,'epoch',epoch::text,
 'version',version_id,'revision',revision::text,'private',document_id IS NOT NULL) FROM visible WHERE resource_id::text=ANY(wanted)
 UNION ALL
 SELECT jsonb_build_object('id',document_id,'kind','document','label',title,'source',source_id,'epoch',epoch::text,
 'version',revision::text,'revision',revision::text,'private',true) FROM docs WHERE document_id::text=ANY(wanted)
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.context_lookup OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.context_lookup FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.context_lookup TO lake_control;

CREATE OR REPLACE FUNCTION lake.context_rows(ws uuid,pins jsonb,phrase text,expanded text,ids uuid[],kinds text[],tags text[])
RETURNS TABLE(id uuid,resource uuid,source uuid,kind text,field text,citation jsonb,body text,
              exact boolean,alias boolean,lex real,document uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH visible AS MATERIALIZED (
  SELECT n.tenant_id,n.source_id,n.epoch,n.resource_id,n.version_id,n.revision,n.kind,n.document_id,
   c.occurrence_id,c.field_name,c.body,c.locator,c.parent,c.start_offset,c.end_offset,c.parser,c.tokens,
   n.observed_at,v.native_version,
   (n.resource_id::text=phrase OR (r.external_id=phrase AND (NOT v.attributes ? 'sys_id' OR n.fields ? 'sys_id'))
     OR (c.field_name='sys_id' AND c.body=phrase)) exact,
   EXISTS(SELECT FROM lake.aliases a WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id,a.version_id,a.namespace)
      =(n.tenant_id,n.source_id,n.epoch,n.resource_id,n.version_id,c.field_name) AND a.alias_key=phrase) alias
  FROM lake.scoped_nodes(ws,pins,CASE WHEN ids IS NULL AND phrase IS NOT NULL THEN lake.lexical_ids(pins,phrase,expanded) ELSE ids END,NULL) n
  JOIN lake.chunks c USING(tenant_id,source_id,epoch,resource_id,version_id)
  JOIN lake.resources r USING(tenant_id,source_id,epoch,resource_id)
  JOIN lake.resource_versions v USING(tenant_id,source_id,epoch,resource_id,version_id)
  WHERE n.fields ? c.field_name AND (ids IS NULL OR n.resource_id=ANY(ids))
  AND (kinds IS NULL OR n.kind=ANY(kinds)) AND (tags IS NULL OR (n.fields->'tags') ?& tags)
 ), q AS (SELECT plainto_tsquery('simple',phrase) || plainto_tsquery('simple',expanded) term)
 SELECT a.occurrence_id,a.resource_id,a.source_id,a.kind,a.field_name,
   jsonb_build_object('id',a.occurrence_id,'resource',a.resource_id,'source',a.source_id,'kind',a.kind,
     'epoch',a.epoch::text,'revision',a.revision::text,'version',a.version_id,'field',a.field_name,
     'nativeRef',a.native_version,'observedAt',a.observed_at,'locator',a.locator,'parent',a.parent,
     'start',a.start_offset,'end',a.end_offset,'parser',a.parser),
   a.body,a.exact,a.alias,CASE WHEN a.tokens @@ q.term THEN ts_rank_cd(a.tokens,q.term) ELSE 0 END,
   coalesce(a.document_id,a.resource_id)
 FROM visible a CROSS JOIN q
$$;
