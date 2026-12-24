-- Candidate sets may include hidden versions. Project again before output.
-- A hidden nearer declaration blocks the same field on a more distant ancestor.
CREATE FUNCTION lake.table_analysis(ws uuid,pins jsonb,technical text)
RETURNS TABLE(item jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER
 SET search_path=pg_catalog SET jit=off AS $$
DECLARE picked uuid[];
BEGIN
 IF jsonb_array_length(pins)<>1 OR technical !~ '^[a-z_][a-z0-9_]{0,159}$' THEN RETURN; END IF;
 WITH RECURSIVE scope AS MATERIALIZED (
   SELECT * FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint,published_revision bigint)
 ), family(id) AS (
   SELECT t.resource_id FROM scope p JOIN lake.graph_terms t USING(source_id,epoch)
   WHERE t.term='table/'||technical
   UNION
   SELECT e.target_id FROM family f JOIN lake.local_edges e ON e.resource_id=f.id
    JOIN scope p USING(source_id,epoch)
    JOIN lake.graph_refs a USING(tenant_id,source_id,epoch,resource_id,version_id,proof)
    WHERE a.relation='extends'
 ), objects AS MATERIALIZED (
   SELECT e.resource_id id FROM scope p JOIN lake.local_edges e USING(source_id,epoch)
    WHERE e.target_id IN (SELECT id FROM family)
   UNION
   SELECT t.resource_id FROM scope p JOIN lake.graph_terms t USING(source_id,epoch)
    WHERE t.term LIKE 'table/%' OR t.term LIKE 'include/%'
   UNION
   SELECT r.resource_id FROM scope p JOIN lake.resources r USING(source_id,epoch)
    WHERE r.kind IN ('acl','dictionary_override','ui_policy_action','data_policy_action')
 ), suffixes AS (
    SELECT DISTINCT split_part(f.term,'.',2) suffix FROM scope p JOIN lake.graph_refs f USING(source_id,epoch)
     WHERE f.resource_id IN (SELECT id FROM objects) AND f.term LIKE 'field/%'
 ), candidates AS (
    SELECT id FROM objects
    UNION SELECT t.resource_id FROM scope p JOIN lake.graph_terms t USING(source_id,epoch)
       WHERE t.term LIKE 'field/%' AND split_part(t.term,'.',2) IN (SELECT suffix FROM suffixes)
    UNION SELECT e.resource_id FROM scope p JOIN lake.local_edges e USING(source_id,epoch)
       JOIN lake.resources r USING(tenant_id,source_id,epoch,resource_id)
       WHERE e.target_id IN (SELECT id FROM objects) AND r.kind='choice'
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
   SELECT * FROM lake.scoped_nodes(ws,pins,picked,NULL)
 )
 SELECT j FROM graph
 UNION ALL
 SELECT jsonb_build_object('resolved',r.resource_id,'name',substring(r.term from 7))
  FROM ranked r JOIN readable v USING(resource_id,version_id)
  WHERE r.pos=1 AND r.n=1 AND v.fields ?& r.required
 UNION ALL
 SELECT jsonb_build_object('effect',substring(t.term from 8),'owner',t.resource_id)
  FROM readable v JOIN lake.graph_terms t USING(tenant_id,source_id,epoch,resource_id,version_id)
  WHERE t.term LIKE 'effect/%' AND v.fields ?& t.required;
END $$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.table_analysis OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.table_analysis FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.table_analysis TO lake_control;
