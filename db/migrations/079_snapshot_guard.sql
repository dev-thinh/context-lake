-- Transactional change tokens, scoped by tenant and source. These hold no
-- permission data. A different token requires a full projection comparison.
CREATE TABLE lake.projection_changes (
 tenant_id uuid, source_id uuid, stamp uuid NOT NULL DEFAULT gen_random_uuid(),
 mapping uuid, PRIMARY KEY(tenant_id,source_id)
);
SELECT lake.isolate('lake.projection_changes');
GRANT SELECT,INSERT,UPDATE ON lake.projection_changes TO lake_reader;
GRANT SELECT ON lake.projection_changes TO lake_control;
CREATE FUNCTION lake.mark_projection_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO lake.projection_changes(tenant_id,source_id,mapping)
 SELECT tenant_id,source_id,CASE WHEN TG_TABLE_NAME='graph_mappings' THEN gen_random_uuid() END
 -- New uploads have no source until their first successful publication.
 FROM (SELECT DISTINCT tenant_id,source_id FROM affected WHERE source_id IS NOT NULL) changed ORDER BY 1,2
 ON CONFLICT(tenant_id,source_id) DO UPDATE SET stamp=excluded.stamp,
   mapping=coalesce(excluded.mapping,lake.projection_changes.mapping);
 RETURN NULL;
END $$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.mark_projection_change OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.mark_projection_change FROM PUBLIC;

-- Transition tables collect bulk operations once. Updates of source keys
-- are prohibited for runtime roles.
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['resource_acl','revision_acl','resources','resource_versions','graph_versions',
   'chunks','developer_fields','developer_access','heads','source_epochs','sources','documents','publications','graph_mappings']
 LOOP
   EXECUTE format('CREATE TRIGGER stamp_insert AFTER INSERT ON lake.%I REFERENCING NEW TABLE AS affected
      FOR EACH STATEMENT EXECUTE FUNCTION lake.mark_projection_change()',t);
   EXECUTE format('CREATE TRIGGER stamp_delete AFTER DELETE ON lake.%I REFERENCING OLD TABLE AS affected
      FOR EACH STATEMENT EXECUTE FUNCTION lake.mark_projection_change()',t);
   EXECUTE format('CREATE TRIGGER stamp_update AFTER UPDATE ON lake.%I REFERENCING NEW TABLE AS affected
      FOR EACH STATEMENT EXECUTE FUNCTION lake.mark_projection_change()',t);
 END LOOP;
END $$;
