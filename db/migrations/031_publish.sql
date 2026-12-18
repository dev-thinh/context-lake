CREATE TABLE lake.heads (
 tenant_id uuid, source_id uuid, epoch bigint, revision bigint NOT NULL,
 PRIMARY KEY(tenant_id,source_id,epoch),
 FOREIGN KEY(tenant_id,source_id,epoch,revision) REFERENCES lake.publications
);
CREATE TABLE lake.outbox (
 tenant_id uuid, source_id uuid, epoch bigint, revision bigint, op text NOT NULL,
 manifest jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), sent_at timestamptz,
 PRIMARY KEY(tenant_id,source_id,epoch,revision), UNIQUE(tenant_id,source_id,epoch,op),
 FOREIGN KEY(tenant_id,source_id,epoch,revision) REFERENCES lake.publications
);
CREATE TABLE lake.lexemes (
 tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, version_id uuid, field_name text,
 tokens tsvector NOT NULL, PRIMARY KEY(tenant_id,source_id,epoch,resource_id,version_id,field_name),
 FOREIGN KEY(tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.resource_versions
);
CREATE INDEX lexical_index ON lake.lexemes USING gin(tokens);
CREATE TABLE lake.declarations (
 tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, version_id uuid,
 field_name text, target_key text, relation text, locator text NOT NULL,
 PRIMARY KEY(tenant_id,source_id,epoch,resource_id,version_id,field_name,target_key,relation),
 FOREIGN KEY(tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.resource_versions
);
SELECT lake.isolate(('lake.'||t)::regclass) FROM unnest(ARRAY['heads','outbox','lexemes','declarations']) t;
GRANT SELECT,INSERT,UPDATE ON lake.heads,lake.outbox TO lake_worker;
GRANT SELECT,INSERT ON lake.lexemes,lake.declarations TO lake_worker;
GRANT SELECT ON lake.lexemes,lake.heads,lake.streams,lake.sync_parts TO lake_reader;
CREATE FUNCTION lake.lexical(ws uuid,src uuid,query text)
RETURNS TABLE(resource_id uuid,version_id uuid,field_name text,locator text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT l.resource_id,l.version_id,l.field_name,v.evidence->>'locator'
 FROM lake.lexemes l JOIN lake.heads h USING(tenant_id,source_id,epoch)
 JOIN lake.resource_versions v USING(tenant_id,source_id,epoch,resource_id,version_id)
 CROSS JOIN LATERAL lake.read_resource(ws,src,l.epoch,l.resource_id,NULL) r
 WHERE l.source_id=src AND v.valid_to IS NULL AND r.version_id=l.version_id AND r.fields ? l.field_name
 AND l.tokens @@ plainto_tsquery('simple',query)
 AND NOT EXISTS(SELECT FROM lake.documents d WHERE d.source_id=src
   AND (d.deleted OR d.owner_id<>current_setting('lake.actor_id')::uuid))
 AND NOT EXISTS(SELECT FROM lake.streams s LEFT JOIN lake.sync_parts p ON
    p.source_id=s.source_id AND p.epoch=s.epoch AND p.partition=v.evidence->>'partition'
    WHERE s.source_id=src AND (s.epoch<>l.epoch OR p.coverage IS DISTINCT FROM 'complete'))
 ORDER BY l.resource_id,l.field_name LIMIT 100
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.lexical OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.lexical FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.lexical TO lake_control,lake_api;
