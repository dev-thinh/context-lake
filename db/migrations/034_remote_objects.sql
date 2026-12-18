CREATE TABLE lake.remote_objects(
 tenant_id uuid,source_id uuid,epoch bigint,digest lake.digest32,
 bucket text NOT NULL,object_key uuid NOT NULL,generation text NOT NULL CHECK(generation NOT IN ('','null')),
 PRIMARY KEY(tenant_id,source_id,epoch,digest), UNIQUE(tenant_id,object_key),
 FOREIGN KEY(tenant_id,source_id,epoch) REFERENCES lake.source_epochs
);
SELECT lake.isolate('lake.remote_objects');
GRANT SELECT,INSERT,DELETE ON lake.remote_objects TO lake_worker;
GRANT SELECT ON lake.remote_objects TO lake_reader;
CREATE FUNCTION lake.remote_ref(ws uuid,src uuid,ep bigint,rid uuid,rev bigint,f text)
RETURNS TABLE(bucket text,object_key uuid,generation text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT b.bucket,b.object_key,b.generation FROM lake.remote_objects b
 JOIN lake.object_ref(ws,src,ep,rid,rev,f) r ON r.digest=encode(b.digest,'hex')
 WHERE b.source_id=src AND b.epoch=ep
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.remote_ref OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.remote_ref FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.remote_ref TO lake_api;
