-- Effects are observations on an owner, not aliases for that resource.
CREATE TABLE lake.graph_effects (
 tenant_id uuid,source_id uuid,epoch bigint,resource_id uuid,version_id uuid,
 relation text CHECK (relation IN ('effect','emits')),name text,receiver text,locator text,
 required text[] NOT NULL,
 PRIMARY KEY(tenant_id,source_id,epoch,resource_id,version_id,relation,name,receiver,locator),
 FOREIGN KEY(tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.graph_versions ON DELETE CASCADE
);
SELECT lake.isolate('lake.graph_effects');
GRANT SELECT,INSERT ON lake.graph_effects TO lake_worker;
GRANT SELECT ON lake.graph_effects TO lake_reader;

-- Candidate sets may include hidden versions. Project again before output.
-- A hidden nearer declaration blocks the same field on a more distant ancestor.
CREATE FUNCTION lake.focused_analysis(ws uuid,pins jsonb,technical text, descendants boolean)
RETURNS TABLE(item jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path=pg_catalog SET jit=off AS $$
DECLARE picked uuid[];
BEGIN
 IF jsonb_array_length(pins)<>1 OR technical !~ '^[a-z_][a-z0-9_]{0,159}$' THEN RETURN; END IF;
 WITH RECURSIVE scope AS MATERIALIZED (
   SELECT * FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)
 ), live AS MATERIALIZED (
   SELECT v.tenant_id,v.source_id,v.epoch,v.resource_id,v.version_id
   FROM scope p JOIN lake.resource_versions v USING(source_id,epoch)
   WHERE v.state='live' AND v.valid_from<=p.published_revision
     AND (v.valid_to IS NULL OR v.valid_to>p.published_revision)
 ), local AS MATERIALIZED (
   SELECT e.resource_id a,e.target_id b,f.relation
   FROM live v JOIN lake.local_edges e USING(tenant_id,source_id,epoch,resource_id,version_id)
   JOIN lake.graph_refs f USING(tenant_id,source_id,epoch,resource_id,version_id,proof)
   JOIN live d ON (d.tenant_id,d.source_id,d.epoch,d.resource_id,d.version_id)
    =(e.tenant_id,e.source_id,e.epoch,e.target_id,e.target_version)
 ), roots(id) AS (
   SELECT t.resource_id FROM live JOIN lake.graph_terms t USING(tenant_id,source_id,epoch,resource_id,version_id)
   WHERE t.term='table/'||technical
 ), ancestors(id) AS (
   SELECT id FROM roots UNION SELECT b FROM ancestors JOIN local ON a=id WHERE relation='extends'
 ), children(id) AS (
   SELECT id FROM roots UNION SELECT a FROM children JOIN local ON b=id WHERE descendants AND relation='extends'
 ), family AS (
   SELECT id FROM ancestors UNION SELECT id FROM children
 ), names AS (
   SELECT t.term FROM live JOIN lake.graph_terms t USING(tenant_id,source_id,epoch,resource_id,version_id)
   WHERE t.resource_id IN (SELECT id FROM family) AND t.term LIKE 'table/%'
 ), owners(id) AS (
   SELECT a FROM local WHERE b IN (SELECT id FROM family) AND relation IN
      ('applies_to','targets','governs','governs_fields','uses_table','defines')
   UNION
   SELECT f.resource_id FROM live JOIN lake.graph_refs f USING(tenant_id,source_id,epoch,resource_id,version_id)
   WHERE f.term LIKE 'field/%' AND 'table/'||split_part(substr(f.term,7),'.',1) IN (SELECT term FROM names)
 ), links AS MATERIALIZED (
   SELECT a,b FROM local WHERE relation IN ('calls','policy','emits','configured_handler')
   UNION ALL SELECT b,a FROM local WHERE relation IN ('calls','policy','emits','configured_handler')
 ), related(id) AS (
   SELECT id FROM owners UNION SELECT b FROM related JOIN links ON a=id
 ), candidates(id) AS (
   SELECT id FROM family UNION SELECT id FROM related
   UNION SELECT b FROM local WHERE a IN (SELECT id FROM related) AND relation NOT IN ('references','belongs_to')
   UNION SELECT a FROM local WHERE b IN (SELECT id FROM owners) AND relation='has_choice'
 )
 SELECT array(SELECT id FROM candidates LIMIT 20001) INTO picked;
 IF cardinality(picked)>20000 THEN RAISE EXCEPTION 'QUOTA_EXCEEDED'; END IF;
 RETURN QUERY
 WITH RECURSIVE graph AS MATERIALIZED (SELECT g.item j FROM lake.project_slice(ws,pins,picked) g),
 tables AS (SELECT j->>'id' id,j->>'label' label FROM graph WHERE j->>'kind'='table'),
 path(id,label,d) AS (
  SELECT id,label,0 FROM tables WHERE label=technical
  UNION SELECT t.id,t.label,x.d+1 FROM path x JOIN graph a ON a.j->>'from'=x.id AND a.j->>'relation'='extends'
    JOIN tables t ON t.id=a.j->>'to' WHERE x.d<16
 ), ranked AS (
   SELECT t.resource_id,t.version_id,t.term,t.required,
    dense_rank() over(partition by split_part(t.term,'.',2) order by x.d) pos,
    count(*) over(partition by t.term) n
   FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)
   JOIN lake.graph_terms t USING(source_id,epoch)
   JOIN lake.resource_versions v USING(tenant_id,source_id,epoch,resource_id,version_id)
   JOIN path x ON split_part(t.term,'.',1)='field/'||x.label
   WHERE t.term LIKE 'field/%' AND v.state='live' AND v.valid_from<=p.published_revision
    AND (v.valid_to IS NULL OR v.valid_to>p.published_revision)
 ), readable AS MATERIALIZED (
   SELECT n.*,array(SELECT o.field_name FROM lake.field_objects o WHERE
     (o.tenant_id,o.source_id,o.epoch,o.resource_id,o.version_id)=
     (n.tenant_id,n.source_id,n.epoch,n.resource_id,n.version_id)
     AND o.field_name IN ('conditions','filter_condition') AND n.fields ? o.field_name
     AND o.digest=sha256(''::bytea)) blank
   FROM lake.scoped_nodes(ws,pins,picked,NULL) n
 )
 SELECT CASE WHEN r.resource_id IS NULL THEN j ELSE j || jsonb_build_object('analysis',jsonb_strip_nulls(jsonb_build_object(
   'when',r.fields->>'when','order',r.fields->>'order',
   'action_query',r.fields->>'action_query','action_delete',r.fields->>'action_delete',
   'action_update',r.fields->>'action_update','action_insert',r.fields->>'action_insert',
   'inherit',r.fields->>'inherit','applies_extended',r.fields->>'applies_extended',
   'filter_condition',CASE WHEN r.fields->>'filter_condition'='' OR 'filter_condition'=ANY(r.blank) THEN '' END,
   'conditions',CASE WHEN r.fields->>'conditions'='' OR 'conditions'=ANY(r.blank) THEN '' END))) END
 FROM graph LEFT JOIN readable r ON r.resource_id::text=j->>'id' AND r.version_id::text=j->>'version'
 UNION ALL
 SELECT jsonb_build_object('resolved',r.resource_id,'name',substring(r.term from 7))
  FROM ranked r JOIN readable v USING(resource_id,version_id)
  WHERE r.pos=1 AND r.n=1 AND v.fields ?& r.required
 UNION ALL
 SELECT jsonb_build_object('effect',substring(t.term from 8),'owner',t.resource_id)
  FROM readable v JOIN lake.graph_terms t USING(tenant_id,source_id,epoch,resource_id,version_id)
  WHERE t.term LIKE 'effect/%' AND v.fields ?& t.required
 UNION ALL
 SELECT jsonb_build_object('effect',concat_ws('/',e.relation,e.name,e.receiver,e.locator),'owner',e.resource_id)
  FROM readable v JOIN lake.graph_effects e USING(tenant_id,source_id,epoch,resource_id,version_id)
  WHERE v.fields ?& e.required;
END $$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.focused_analysis OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.focused_analysis FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.focused_analysis TO lake_control;

-- Keep existing SQL callers on the same resolver without the new metadata.
CREATE OR REPLACE FUNCTION lake.table_analysis(ws uuid,pins jsonb,technical text)
RETURNS TABLE(item jsonb) LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path=pg_catalog SET jit=off AS $$
 SELECT g.item - 'analysis' FROM lake.focused_analysis(ws,pins,technical,false) g
$$;
