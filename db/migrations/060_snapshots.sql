-- Actor-private, expiring metadata only. No text, vectors or cached authorization.
CREATE TABLE lake.snapshots (
 tenant_id uuid, actor_id uuid, snapshot_id uuid DEFAULT gen_random_uuid(),
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '15 minutes',
 context jsonb NOT NULL, signing_key text NOT NULL,
 PRIMARY KEY(tenant_id,actor_id,snapshot_id),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES lake.principals
);
SELECT lake.isolate('lake.snapshots');
CREATE POLICY own_snapshot ON lake.snapshots AS RESTRICTIVE
 USING(actor_id=current_setting('lake.actor_id')::uuid);
CREATE INDEX snapshot_cleanup ON lake.snapshots(tenant_id,actor_id,expires_at);
GRANT SELECT,INSERT,DELETE ON lake.snapshots TO lake_control;

GRANT SELECT(created_at) ON lake.outbox TO lake_reader;
GRANT SELECT(tenant_id,owner_id,document_id,title,filename,base_revision,state,deleting) ON lake.uploads TO lake_reader;

-- Resolve only concrete mounts. A private document is its own workspace.
CREATE FUNCTION lake.context_sources(ws uuid, requested jsonb, personal boolean)
RETURNS TABLE(source_id uuid, epoch text, head text, published_revision text, enrichment_revision text,
 coverage text, covered_through timestamptz, valid boolean, authorized boolean, local boolean,
 domain_id uuid, stage text, parts text[], fault boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH selectors AS (
 SELECT source_id,epoch wanted_epoch,published_revision FROM jsonb_to_recordset(requested) r(source_id uuid, epoch text, published_revision text)
 )
 SELECT s.source_id,e.epoch::text,coalesce(h.revision,0)::text,coalesce(r.published_revision,h.revision::text,'0'),
        coalesce(en.enrichment_revision,0)::text,
        CASE WHEN o.revision IS NULL THEN 'unknown' WHEN s.provider='file' THEN 'complete'
             WHEN o.revision<>h.revision THEN 'unknown' ELSE stats.coverage END,
        CASE WHEN s.provider='file' THEN o.created_at WHEN o.revision=h.revision THEN stats.covered END,
        (r.wanted_epoch IS NULL OR r.wanted_epoch=e.epoch::text) AND
          (o.revision IS NOT NULL OR coalesce(r.published_revision,h.revision::text,'0')='0'),
        s.status='active' AND (s.provider='file' OR EXISTS (
          SELECT FROM lake.source_connections sc JOIN lake.connections c USING(tenant_id,connection_id)
          WHERE sc.source_id=s.source_id AND c.config_version=c.verified_version AND c.verified_until>statement_timestamp()
          AND (t.source_id IS NULL OR (t.connection_id=c.connection_id AND t.epoch=e.epoch AND
            t.config_version=c.config_version AND t.probe_hash=c.probe_hash AND c.state='verified'))))
        -- A failed verification cannot turn an actor's previously granted
        -- records into a successful empty result. Ignore unrelated readers.
        AND NOT EXISTS(
          SELECT FROM lake.resources b
          CROSS JOIN LATERAL (
            SELECT a.state,a.verified_until FROM lake.resource_acl a
            WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id)=(b.tenant_id,b.source_id,b.epoch,b.resource_id)
            ORDER BY a.acl_version DESC LIMIT 1
          ) latest
          WHERE (b.tenant_id,b.source_id,b.epoch)=(s.tenant_id,s.source_id,e.epoch) AND b.retired_at IS NULL
          AND (latest.state='unknown' OR latest.verified_until<=statement_timestamp())
          AND (SELECT a.readers ? g.principal_id::text FROM lake.resource_acl a
            WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id)=(b.tenant_id,b.source_id,b.epoch,b.resource_id)
            AND a.state='verified' ORDER BY a.acl_version DESC LIMIT 1)
        ),
        s.provider='file',s.permission_domain,t.stage,stats.parts,t.fault IS NOT NULL
 FROM lake.sources s JOIN lake.source_epochs e USING(tenant_id,source_id)
 LEFT JOIN selectors r USING(source_id)
 LEFT JOIN lake.documents d USING(tenant_id,source_id)
 JOIN lake.source_grants g USING(tenant_id,source_id)
 JOIN lake.memberships m USING(tenant_id,workspace_id,principal_id)
 LEFT JOIN lake.heads h USING(tenant_id,source_id,epoch)
 LEFT JOIN lake.enrichment en USING(tenant_id,source_id,epoch)
 LEFT JOIN lake.outbox o ON (o.tenant_id,o.source_id,o.epoch)=(s.tenant_id,s.source_id,e.epoch)
    AND o.revision::text=coalesce(r.published_revision,h.revision::text) AND o.revision<=h.revision
 LEFT JOIN lake.streams t ON (t.tenant_id,t.source_id)=(s.tenant_id,s.source_id)
 CROSS JOIN LATERAL (
    SELECT array_agg(x->>'partition') parts,
      CASE WHEN bool_and(coalesce(p.coverage='complete' AND p.success_ms IS NOT NULL,false)) THEN 'complete'
           WHEN bool_or(p.coverage<>'unknown') THEN 'partial' ELSE 'unknown' END coverage,
      CASE WHEN bool_and(coalesce(p.coverage='complete' AND p.success_ms IS NOT NULL,false))
           THEN to_timestamp(min(p.success_ms)/1000.0) END covered
    FROM jsonb_array_elements(s.selection) x LEFT JOIN lake.sync_parts p ON
      (p.tenant_id,p.source_id,p.epoch,p.fingerprint,p.partition)=(s.tenant_id,s.source_id,e.epoch,t.fingerprint,x->>'partition')
 ) stats
 WHERE NOT EXISTS(SELECT FROM lake.source_epochs a WHERE a.source_id=e.source_id AND a.epoch>e.epoch)
 AND g.principal_id=current_setting('lake.actor_id')::uuid
 AND (g.expires_at IS NULL OR g.expires_at>statement_timestamp())
 AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp())
 AND g.workspace_id=coalesce(d.document_id,ws)
 AND ((d.document_id IS NULL AND r.source_id IS NOT NULL) OR
    (personal AND d.owner_id=g.principal_id AND NOT d.deleted AND d.revision>0 AND
     (r.source_id IS NOT NULL OR NOT EXISTS(SELECT FROM selectors z JOIN lake.documents f USING(source_id)
       WHERE f.owner_id=g.principal_id AND NOT f.deleted))))
 ORDER BY s.source_id
$$;

-- A head change does not select new versions. Membership, grants and the
-- intersection of published and latest field ACLs still apply at every read.
CREATE FUNCTION lake.context_nodes(ws uuid,pins jsonb)
RETURNS TABLE(tenant_id uuid,source_id uuid,epoch bigint,resource_id uuid,version_id uuid,
 extractor text,locator text,kind text,fields jsonb,document_id uuid,title text,revision bigint,
 observed_at timestamptz,filename text)
LANGUAGE sql STABLE SECURITY INVOKER ROWS 2000 SET search_path=pg_catalog AS $$
 SELECT g.tenant_id,g.source_id,g.epoch,g.resource_id,g.version_id,g.extractor,g.locator,r.kind,
        a.fields,d.document_id,u.title,p.published_revision,v.observed_at,u.filename
 FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)
 JOIN lake.resource_versions v USING(source_id,epoch)
 JOIN lake.graph_versions g USING(tenant_id,source_id,epoch,resource_id,version_id)
 JOIN lake.resources r USING(tenant_id,source_id,epoch,resource_id)
 LEFT JOIN lake.documents d USING(tenant_id,source_id)
 LEFT JOIN lake.uploads u ON (u.tenant_id,u.document_id,u.owner_id)=(d.tenant_id,d.document_id,d.owner_id)
   AND u.base_revision=p.published_revision-1 AND u.state='complete' AND NOT u.deleting
 CROSS JOIN LATERAL lake.read_resource(coalesce(d.document_id,ws),g.source_id,g.epoch,g.resource_id,p.published_revision) a
 WHERE v.valid_from<=p.published_revision AND (v.valid_to IS NULL OR v.valid_to>p.published_revision)
 AND v.version_id=a.version_id
 AND (d.document_id IS NULL OR (NOT d.deleted AND d.owner_id=current_setting('lake.actor_id')::uuid))
 AND NOT EXISTS(SELECT FROM lake.source_epochs e WHERE e.source_id=g.source_id AND e.epoch>g.epoch)
$$;

CREATE FUNCTION lake.context_projection(ws uuid,pins jsonb)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(n.source_id,n.resource_id,n.version_id,
 n.extractor,(SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(n.fields) k),c.occurrence_id)
 ORDER BY n.source_id,n.resource_id,c.occurrence_id)::text,'[]'),'UTF8')),'hex')
 FROM lake.context_nodes(ws,pins) n LEFT JOIN lake.chunks c
 ON (c.tenant_id,c.source_id,c.epoch,c.resource_id,c.version_id)=(n.tenant_id,n.source_id,n.epoch,n.resource_id,n.version_id)
 AND n.fields ? c.field_name
$$;

CREATE FUNCTION lake.context_rows(ws uuid,pins jsonb,phrase text,expanded text,ids uuid[],kinds text[],tags text[])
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
  FROM lake.context_nodes(ws,pins) n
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

-- As in 052, resolve ambiguity and inherited overrides before field filtering.
-- Replace active heads and file names with the selected publication intervals.
CREATE FUNCTION lake.context_graph(ws uuid, pins jsonb)
RETURNS TABLE(item jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH RECURSIVE visible AS MATERIALIZED (
 SELECT * FROM lake.context_nodes(ws,pins)
 ), inventory AS MATERIALIZED (
 SELECT v.tenant_id,v.source_id,v.epoch,v.resource_id,v.version_id
 FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)
 JOIN lake.resource_versions v USING(source_id,epoch)
 WHERE v.state='live' AND v.valid_from<=p.published_revision AND (v.valid_to IS NULL OR v.valid_to>p.published_revision)
 ), historical_docs AS (
 SELECT DISTINCT v.tenant_id,v.document_id,d.owner_id,v.source_id,v.filename FROM visible v
 JOIN lake.documents d USING(tenant_id,source_id,document_id)
 ), resolution AS (
 SELECT f.*, c.matches,c.dst,c.target_version,c.target_fields,c.target_source,
 CASE WHEN c.matches=0 THEN 'unresolved' WHEN c.matches=1 THEN 'resolved' ELSE 'ambiguous' END AS state
 FROM lake.graph_refs f JOIN inventory g USING(tenant_id,source_id,epoch,resource_id,version_id)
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
ALTER FUNCTION lake.context_sources OWNER TO lake_reader;
ALTER FUNCTION lake.context_nodes OWNER TO lake_reader;
ALTER FUNCTION lake.context_projection OWNER TO lake_reader;
ALTER FUNCTION lake.context_rows OWNER TO lake_reader;
ALTER FUNCTION lake.context_graph OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.context_sources,lake.context_nodes,lake.context_projection,lake.context_rows,lake.context_graph FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.context_sources,lake.context_projection,lake.context_rows,lake.context_graph TO lake_control;
