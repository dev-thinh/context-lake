-- P1 records revision anchors. P3 adds publication manifests and committed heads.
CREATE TABLE lake.publications (
  tenant_id uuid, source_id uuid, epoch bigint, revision bigint CHECK (revision>0), parent_revision bigint,
  PRIMARY KEY (tenant_id,source_id,epoch,revision),
  FOREIGN KEY (tenant_id,source_id,epoch) REFERENCES lake.source_epochs,
  FOREIGN KEY (tenant_id,source_id,epoch,parent_revision) REFERENCES lake.publications,
  CHECK (parent_revision IS NOT DISTINCT FROM nullif(revision-1,0))
);

-- A recreated provider ID starts a new lifetime. Retired IDs remain addressable by R.
CREATE TABLE lake.resources (
  tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK(kind<>''), external_id text NOT NULL CHECK(external_id<>''),
  retired_at bigint,
  PRIMARY KEY (tenant_id,source_id,epoch,resource_id),
  FOREIGN KEY (tenant_id,source_id,epoch) REFERENCES lake.source_epochs,
  FOREIGN KEY (tenant_id,source_id,epoch,retired_at) REFERENCES lake.publications
);
CREATE UNIQUE INDEX active_identity ON lake.resources(tenant_id,source_id,epoch,kind,external_id)
  WHERE retired_at IS NULL;
CREATE INDEX lifetimes ON lake.resources(tenant_id,source_id,epoch,kind,external_id,retired_at DESC);

CREATE TABLE lake.resource_acl (
  tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, acl_version bigint CHECK(acl_version>0),
  state text NOT NULL CHECK(state IN ('verified','unknown','blocked')), verified_until timestamptz,
  readers jsonb NOT NULL CHECK(jsonb_typeof(readers)='object'), policy_digest lake.digest32 NOT NULL,
  CHECK (CASE WHEN state='verified' THEN verified_until IS NOT NULL ELSE readers='{}' END),
  PRIMARY KEY (tenant_id,source_id,epoch,resource_id,acl_version),
  FOREIGN KEY (tenant_id,source_id,epoch,resource_id) REFERENCES lake.resources
);
CREATE TABLE lake.resource_versions (
  tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, version_id uuid DEFAULT gen_random_uuid(),
  native_version text NOT NULL, valid_from bigint NOT NULL, valid_to bigint,
  state text NOT NULL CHECK(state IN ('live','tombstone')),
  record_hash lake.digest32 NOT NULL, metadata_hash lake.digest32 NOT NULL, link_hash lake.digest32 NOT NULL,
  input_hash lake.digest32 NOT NULL, acl_hash lake.digest32 NOT NULL, acl_version bigint NOT NULL,
  observed_at timestamptz NOT NULL, evidence jsonb NOT NULL, deletion_proof text,
  attributes jsonb NOT NULL CHECK(jsonb_typeof(attributes)='object'),
  PRIMARY KEY (tenant_id,source_id,epoch,resource_id,version_id),
  UNIQUE (tenant_id,source_id,epoch,resource_id,valid_from),
  FOREIGN KEY (tenant_id,source_id,epoch,resource_id,acl_version) REFERENCES lake.resource_acl,
  FOREIGN KEY (tenant_id,source_id,epoch,valid_from) REFERENCES lake.publications,
  FOREIGN KEY (tenant_id,source_id,epoch,valid_to) REFERENCES lake.publications,
  CHECK (valid_from>0 AND (valid_to IS NULL OR valid_to>valid_from)),
  CHECK (jsonb_typeof(evidence)='object' AND evidence ?& ARRAY['nativeVersion','locator','observedAt']
    AND evidence->>'nativeVersion'=native_version AND (evidence->>'observedAt')::timestamptz=observed_at),
  CHECK (CASE WHEN state='tombstone' THEN attributes='{}' AND coalesce(deletion_proof,'')<>''
              ELSE deletion_proof IS NULL END),
  EXCLUDE USING gist (tenant_id WITH =,source_id WITH =,epoch WITH =,resource_id WITH =,
    int8range(valid_from,valid_to,'[)') WITH &&)
);
CREATE UNIQUE INDEX one_open_version ON lake.resource_versions(tenant_id,source_id,epoch,resource_id)
  WHERE valid_to IS NULL;
CREATE TABLE lake.aliases (
  tenant_id uuid, source_id uuid, epoch bigint, resource_id uuid, version_id uuid,
  namespace text, alias_key text, display_value text NOT NULL, normalizer_version text NOT NULL,
  PRIMARY KEY (tenant_id,source_id,epoch,resource_id,version_id,namespace,alias_key),
  FOREIGN KEY (tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.resource_versions
);
CREATE INDEX alias_lookup ON lake.aliases(tenant_id,source_id,epoch,namespace,alias_key);

-- The only permitted change closes a previously open interval. Check its successor at commit.
CREATE FUNCTION lake.check_successor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.valid_to IS NOT NULL OR NEW.valid_to IS NULL OR NOT EXISTS (
    SELECT FROM lake.resource_versions v WHERE (v.tenant_id,v.source_id,v.epoch,v.resource_id,v.valid_from)
      =(NEW.tenant_id,NEW.source_id,NEW.epoch,NEW.resource_id,NEW.valid_to)
  ) THEN RAISE EXCEPTION 'invalid version transition'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER version_continuity AFTER UPDATE ON lake.resource_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION lake.check_successor();

SELECT lake.isolate(('lake.'||t)::regclass) FROM unnest(ARRAY['publications','resources','resource_acl',
  'resource_versions','aliases']) t;
GRANT SELECT,INSERT ON lake.publications,lake.resources,lake.resource_versions,lake.resource_acl,lake.aliases TO lake_worker;
GRANT UPDATE(valid_to) ON lake.resource_versions TO lake_worker;
GRANT UPDATE(retired_at) ON lake.resources TO lake_worker;
GRANT SELECT ON lake.resources,lake.resource_versions,lake.resource_acl,lake.aliases TO lake_reader;

-- API has EXECUTE only. The function owner is a NOLOGIN role subject to FORCE RLS.
CREATE FUNCTION lake.read_resource(workspace uuid, src uuid, ep bigint, rid uuid, rev bigint)
RETURNS TABLE(version_id uuid, fields jsonb, aliases jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH actor AS (SELECT nullif(current_setting('lake.actor_id',true),'')::uuid AS id)
  SELECT v.version_id, visible.fields,
    coalesce((SELECT jsonb_agg(a.display_value ORDER BY a.namespace,a.alias_key) FROM lake.aliases a
      WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id,a.version_id)
        =(v.tenant_id,v.source_id,v.epoch,v.resource_id,v.version_id)
      AND visible.fields ? a.namespace AND visible.fields->>a.namespace=a.display_value),'[]'::jsonb)
  FROM lake.resources r
  JOIN lake.sources s USING(tenant_id,source_id)
  JOIN lake.resource_versions v USING(tenant_id,source_id,epoch,resource_id)
  JOIN lake.resource_acl original USING(tenant_id,source_id,epoch,resource_id,acl_version)
  JOIN lake.source_grants g USING(tenant_id,source_id)
  JOIN lake.memberships m USING(tenant_id,workspace_id,principal_id)
  CROSS JOIN actor
  CROSS JOIN LATERAL (
    SELECT * FROM lake.resource_acl a WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id)
      =(r.tenant_id,r.source_id,r.epoch,r.resource_id) ORDER BY a.acl_version DESC LIMIT 1
  ) latest
  CROSS JOIN LATERAL (
    SELECT jsonb_object_agg(f.key,f.value) AS fields FROM jsonb_each(v.attributes) f
    WHERE (original.readers->actor.id::text) ? f.key AND (latest.readers->actor.id::text) ? f.key
  ) visible
  WHERE r.source_id=src AND r.epoch=ep AND r.resource_id=rid AND r.retired_at IS NULL
    AND g.workspace_id=workspace AND g.principal_id=actor.id AND s.status='active'
    AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp())
    AND (g.expires_at IS NULL OR g.expires_at>statement_timestamp())
    AND (s.provider='file' OR EXISTS(
      SELECT FROM lake.source_connections sc JOIN lake.connections c USING(tenant_id,connection_id)
      WHERE sc.tenant_id=s.tenant_id AND sc.source_id=s.source_id AND c.verified_version=c.config_version
        AND c.verified_until>statement_timestamp()))
    AND original.state='verified' AND latest.state='verified' AND latest.verified_until>statement_timestamp()
    AND v.state='live' AND visible.fields IS NOT NULL
    AND CASE WHEN rev IS NULL THEN v.valid_to IS NULL ELSE
      v.valid_from<=rev AND (v.valid_to IS NULL OR v.valid_to>rev) AND EXISTS (
        SELECT FROM lake.publications p WHERE (p.tenant_id,p.source_id,p.epoch,p.revision)=(r.tenant_id,src,ep,rev))
    END
$$;
GRANT SELECT ON lake.publications TO lake_reader;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.read_resource OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.read_resource FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.read_resource TO lake_api;
