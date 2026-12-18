-- Only the trusted writer binds a blob to a specific version and field.
CREATE TABLE lake.field_objects (
  tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, version_id uuid,
  field_name text, digest lake.digest32 NOT NULL,
  PRIMARY KEY(tenant_id,source_id,epoch,resource_id,version_id,field_name),
  FOREIGN KEY(tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.resource_versions
);
SELECT lake.isolate('lake.field_objects');
GRANT INSERT ON lake.field_objects TO lake_worker;
GRANT SELECT ON lake.field_objects TO lake_reader;
CREATE FUNCTION lake.object_ref(workspace uuid,src uuid,ep bigint,rid uuid,rev bigint,field_key text)
RETURNS TABLE(version_id uuid,digest text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT v.version_id,encode(o.digest,'hex')
  FROM lake.read_resource(workspace,src,ep,rid,rev) v
  JOIN lake.field_objects o USING(version_id)
  WHERE o.source_id=src AND o.epoch=ep AND o.resource_id=rid
    AND o.field_name=field_key AND v.fields ? field_key
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.object_ref OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.object_ref FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.object_ref TO lake_api;
