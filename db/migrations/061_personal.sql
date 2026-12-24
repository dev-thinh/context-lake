CREATE TABLE lake.personal (
 tenant_id uuid, owner_id uuid, entry_id uuid DEFAULT gen_random_uuid(),
 category text NOT NULL CHECK(category IN ('views','annotations')),
 workspace_id uuid, personal boolean NOT NULL, refs uuid[] NOT NULL, payload jsonb NOT NULL,
 version bigint NOT NULL DEFAULT 1,
 PRIMARY KEY(tenant_id,owner_id,entry_id),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES lake.principals,
 FOREIGN KEY(tenant_id,workspace_id) REFERENCES lake.workspaces
);
CREATE UNIQUE INDEX one_private_link ON lake.personal(tenant_id,owner_id,refs)
 WHERE category='annotations' AND payload->>'kind'='my_link';
CREATE TABLE lake.receipts (
 tenant_id uuid,owner_id uuid,route text,request_key text,fingerprint text NOT NULL,
 authz_version bigint NOT NULL,response jsonb NOT NULL,created_at timestamptz DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,owner_id,route,request_key),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES lake.principals
);
SELECT lake.isolate('lake.personal');
SELECT lake.isolate('lake.receipts');
CREATE POLICY owner_only ON lake.personal AS RESTRICTIVE USING(owner_id=current_setting('lake.actor_id')::uuid);
CREATE POLICY owner_only ON lake.receipts AS RESTRICTIVE USING(owner_id=current_setting('lake.actor_id')::uuid);
GRANT SELECT,INSERT,UPDATE,DELETE ON lake.personal TO lake_control;
GRANT SELECT,INSERT ON lake.receipts TO lake_control;

-- A saved selection never grants access. Re-evaluate all its endpoints when listing or reopening.
CREATE FUNCTION lake.targets_visible(ws uuid, include_private boolean, targets uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH visible AS MATERIALIZED (SELECT resource_id,document_id FROM lake.visible_graph_nodes(ws,include_private))
 SELECT NOT EXISTS(SELECT FROM unnest(targets) t WHERE NOT EXISTS(
  SELECT FROM visible WHERE resource_id=t OR document_id=t))
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.targets_visible OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.targets_visible FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.targets_visible TO lake_control;
