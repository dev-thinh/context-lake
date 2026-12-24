-- Time-based failures must remain observable without any writes.
CREATE INDEX acl_expiring ON lake.resource_acl(tenant_id,source_id,epoch,verified_until,resource_id,acl_version);
CREATE INDEX acl_unknown ON lake.resource_acl(tenant_id,source_id,epoch,resource_id,acl_version) WHERE state='unknown';
CREATE INDEX live_intervals ON lake.resource_versions(tenant_id,source_id,epoch,valid_from,valid_to) WHERE state='live';
CREATE INDEX source_partition ON lake.resource_versions(tenant_id,source_id,epoch,(evidence->>'partition')) WHERE valid_to IS NULL;
CREATE INDEX audit_by_actor ON lake.audit(tenant_id,actor_id,operation,created_at DESC);
CREATE INDEX personal_refs ON lake.personal USING gin(refs);

CREATE OR REPLACE FUNCTION lake.context_sources(ws uuid, requested jsonb, personal boolean)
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
          SELECT FROM lake.resource_acl latest
          JOIN lake.resources b USING(tenant_id,source_id,epoch,resource_id)
          WHERE NOT EXISTS (
            SELECT FROM lake.resource_acl newer
            WHERE (newer.tenant_id,newer.source_id,newer.epoch,newer.resource_id) =
              (latest.tenant_id,latest.source_id,latest.epoch,latest.resource_id)
            AND newer.acl_version > latest.acl_version)
          AND (b.tenant_id,b.source_id,b.epoch)=(s.tenant_id,s.source_id,e.epoch) AND b.retired_at IS NULL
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

-- Evaluate grants, developer decision and head once per pin. Match a version
-- against both the publication policy and the latest policy before projecting
-- values. No full record or alias is returned to the caller.
CREATE FUNCTION lake.scoped_nodes(ws uuid,pins jsonb,ids uuid[],doc_ids uuid[])
RETURNS TABLE(tenant_id uuid,source_id uuid,epoch bigint,resource_id uuid,version_id uuid,
 extractor text,locator text,kind text,fields jsonb,document_id uuid,title text,revision bigint,
 observed_at timestamptz,filename text)
LANGUAGE sql STABLE SECURITY INVOKER ROWS 2000 SET search_path=pg_catalog SET jit=off AS $$
 WITH scope AS MATERIALIZED (
  SELECT s.tenant_id,p.source_id,p.epoch,p.published_revision rev,d.document_id,u.title,u.filename,
    m.principal_id::text actor, h.revision head,
    (s.developer_required OR (s.provider='servicenow' AND coalesce(current_setting('lake.developer',true),'')='strict')) gated,
    lake.decision(p.source_id,p.epoch) decision
  FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)
  JOIN lake.sources s USING(source_id)
  JOIN lake.publications pub ON (pub.tenant_id,pub.source_id,pub.epoch,pub.revision) =
    (s.tenant_id,p.source_id,p.epoch,p.published_revision)
  JOIN lake.source_grants g ON (g.tenant_id,g.source_id)=(s.tenant_id,s.source_id)
  JOIN lake.memberships m ON (m.tenant_id,m.workspace_id,m.principal_id)=(g.tenant_id,g.workspace_id,g.principal_id)
  LEFT JOIN lake.heads h ON (h.tenant_id,h.source_id,h.epoch)=(s.tenant_id,p.source_id,p.epoch)
  LEFT JOIN lake.documents d ON (d.tenant_id,d.source_id)=(s.tenant_id,p.source_id)
  LEFT JOIN lake.uploads u ON (u.tenant_id,u.document_id,u.owner_id)=(d.tenant_id,d.document_id,d.owner_id)
    AND u.base_revision=p.published_revision-1 AND u.state='complete' AND NOT u.deleting
  WHERE s.status='active' AND g.workspace_id=coalesce(d.document_id,ws)
    AND m.principal_id=current_setting('lake.actor_id')::uuid
    AND (d.document_id IS NULL OR (NOT d.deleted AND d.owner_id=m.principal_id))
    AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp())
    AND (g.expires_at IS NULL OR g.expires_at>statement_timestamp())
    AND NOT EXISTS(SELECT FROM lake.source_epochs e WHERE e.tenant_id=s.tenant_id AND e.source_id=p.source_id AND e.epoch>p.epoch)
    AND (s.provider='file' OR EXISTS(
      SELECT FROM lake.source_connections sc JOIN lake.connections c USING(tenant_id,connection_id)
      WHERE sc.tenant_id=s.tenant_id AND sc.source_id=s.source_id AND c.verified_version=c.config_version
        AND c.verified_until>statement_timestamp()))
 )
 SELECT g.tenant_id,g.source_id,g.epoch,g.resource_id,g.version_id,g.extractor,g.locator,r.kind,
   visible.fields,p.document_id,p.title,p.rev,v.observed_at,p.filename
 FROM scope p
 JOIN LATERAL (
   SELECT rv.* FROM lake.resource_versions rv
   WHERE (rv.tenant_id,rv.source_id,rv.epoch)=(p.tenant_id,p.source_id,p.epoch)
     AND (ids IS NULL OR p.document_id=ANY(doc_ids))
   UNION ALL
   SELECT rv.* FROM lake.resource_versions rv
   WHERE (rv.tenant_id,rv.source_id,rv.epoch)=(p.tenant_id,p.source_id,p.epoch)
     AND ids IS NOT NULL AND NOT coalesce(p.document_id=ANY(doc_ids),false)
     AND rv.resource_id=ANY(ids)
 ) v ON true
 JOIN lake.graph_versions g ON (g.tenant_id,g.source_id,g.epoch,g.resource_id,g.version_id)=
    (v.tenant_id,v.source_id,v.epoch,v.resource_id,v.version_id)
 JOIN lake.resources r ON (r.tenant_id,r.source_id,r.epoch,r.resource_id)=
    (v.tenant_id,v.source_id,v.epoch,v.resource_id)
 JOIN lake.resource_acl original ON (original.tenant_id,original.source_id,original.epoch,original.resource_id)
   =(v.tenant_id,v.source_id,v.epoch,v.resource_id) AND original.acl_version=coalesce((
     SELECT a.acl_version FROM lake.revision_acl a
     WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id)=(v.tenant_id,v.source_id,v.epoch,v.resource_id)
       AND a.revision BETWEEN v.valid_from AND p.rev ORDER BY a.revision DESC LIMIT 1),v.acl_version)
 CROSS JOIN LATERAL (
   SELECT state,readers,verified_until FROM lake.resource_acl a WHERE
     (a.tenant_id,a.source_id,a.epoch,a.resource_id)=(v.tenant_id,v.source_id,v.epoch,v.resource_id)
   ORDER BY a.acl_version DESC LIMIT 1
 ) latest
 LEFT JOIN lake.developer_fields dev ON p.gated AND dev.tenant_id=p.tenant_id AND dev.actor_id=p.actor::uuid
   AND (dev.source_id,dev.epoch,dev.resource_id,dev.version_id)=(v.source_id,v.epoch,v.resource_id,v.version_id)
   AND dev.decision_id=p.decision
 CROSS JOIN LATERAL (
   SELECT jsonb_object_agg(k,val) fields FROM jsonb_each(v.attributes) f(k,val)
   WHERE (original.readers->p.actor) ? k AND (latest.readers->p.actor) ? k
     AND (NOT p.gated OR (k=ANY(dev.allowed) AND (dev.history OR p.head=p.rev)))
 ) visible
 WHERE v.state='live' AND r.retired_at IS NULL AND v.valid_from<=p.rev AND (v.valid_to IS NULL OR v.valid_to>p.rev)
   AND original.state='verified' AND latest.state='verified' AND latest.verified_until>statement_timestamp()
   AND visible.fields IS NOT NULL
$$;

GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.scoped_nodes OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.scoped_nodes FROM PUBLIC;

CREATE OR REPLACE FUNCTION lake.context_nodes(ws uuid,pins jsonb)
RETURNS TABLE(tenant_id uuid,source_id uuid,epoch bigint,resource_id uuid,version_id uuid,
 extractor text,locator text,kind text,fields jsonb,document_id uuid,title text,revision bigint,
 observed_at timestamptz,filename text)
LANGUAGE sql STABLE SECURITY INVOKER ROWS 2000 SET search_path=pg_catalog SET jit=off AS $$
 SELECT * FROM lake.scoped_nodes(ws,pins,NULL,NULL)
$$;

-- Aggregate fixed-size digests in bounded groups instead of one huge JSON value.
CREATE FUNCTION lake.projection_summary(ws uuid,pins jsonb)
RETURNS TABLE(hash text,summary jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
 WITH nodes AS MATERIALIZED (
   SELECT tenant_id,source_id,epoch,resource_id,version_id,extractor,kind,document_id,
      ARRAY(SELECT k FROM jsonb_object_keys(fields) k ORDER BY k) keys
   FROM lake.context_nodes(ws,pins)
 ), leaves AS (
   SELECT row_number() OVER(ORDER BY n.source_id,n.resource_id,c.occurrence_id) seq,
    encode(sha256(convert_to(jsonb_build_array(n.source_id,n.resource_id,n.version_id,n.extractor,
      n.kind,n.document_id,n.keys,c.occurrence_id)::text,'UTF8')),'hex') val
   FROM nodes n LEFT JOIN lake.chunks c
   ON (c.tenant_id,c.source_id,c.epoch,c.resource_id,c.version_id)=(n.tenant_id,n.source_id,n.epoch,n.resource_id,n.version_id)
   AND c.field_name=ANY(n.keys)
 ), blocks AS (
   SELECT (seq-1)/2048 part, encode(sha256(convert_to(string_agg(val,'' ORDER BY seq),'UTF8')),'hex') val
   FROM leaves GROUP BY 1
 ), counts AS (
   SELECT source_id AS source,count(*)::int AS count,(array_agg(distinct kind ORDER BY kind))[1:100] AS kinds
   FROM (SELECT source_id,kind FROM nodes
     UNION ALL SELECT DISTINCT source_id,'document' FROM nodes WHERE document_id IS NOT NULL) entries
   GROUP BY source_id
 )
 SELECT encode(sha256(convert_to(coalesce(string_agg(val,'' ORDER BY part),''),'UTF8')),'hex'),
   coalesce((SELECT jsonb_agg(counts ORDER BY source) FROM counts),'[]'::jsonb) FROM blocks
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.projection_summary OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.projection_summary FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.projection_summary TO lake_control;

CREATE OR REPLACE FUNCTION lake.context_projection(ws uuid,pins jsonb)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT hash FROM lake.projection_summary(ws,pins)
$$;
