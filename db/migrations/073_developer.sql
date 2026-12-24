-- Only a trusted source verifier can write these decisions. No API role can self-assert them.
ALTER TABLE lake.sources ADD COLUMN developer_required boolean NOT NULL DEFAULT false;
CREATE TABLE lake.developer_access(
 tenant_id uuid,source_id uuid,epoch bigint,actor_id uuid,sys_id text NOT NULL CHECK(sys_id ~ '^[a-f0-9]{32}$'),
 decision_id uuid NOT NULL DEFAULT gen_random_uuid(),verified_at timestamptz NOT NULL,
 valid_until timestamptz NOT NULL,config_version bigint NOT NULL,revoked boolean NOT NULL DEFAULT false,
 CHECK(verified_at<valid_until),
 PRIMARY KEY(tenant_id,source_id,epoch,actor_id),
 UNIQUE(tenant_id,source_id,epoch,actor_id,decision_id),
 FOREIGN KEY(tenant_id,source_id,epoch) REFERENCES lake.source_epochs,
 FOREIGN KEY(tenant_id,actor_id) REFERENCES lake.principals
);
CREATE TABLE lake.developer_fields(
 tenant_id uuid,source_id uuid,epoch bigint,actor_id uuid,decision_id uuid,resource_id uuid,version_id uuid,
 allowed text[] NOT NULL,history boolean NOT NULL DEFAULT false,compare boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,source_id,epoch,actor_id,decision_id,resource_id,version_id),
 FOREIGN KEY(tenant_id,source_id,epoch,actor_id,decision_id) REFERENCES lake.developer_access(tenant_id,source_id,epoch,actor_id,decision_id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.resource_versions
);
-- References only. A missing capture or baseline cannot be filled from the current version.
CREATE TABLE lake.developer_work(
 tenant_id uuid,source_id uuid,epoch bigint,actor_id uuid,decision_id uuid,resource_id uuid,
 update_set uuid, captured bigint,baseline bigint, preference text CHECK(preference IN ('compact','expanded')),
 PRIMARY KEY(tenant_id,source_id,epoch,actor_id,decision_id,resource_id,update_set),
 FOREIGN KEY(tenant_id,source_id,epoch,actor_id,decision_id) REFERENCES lake.developer_access(tenant_id,source_id,epoch,actor_id,decision_id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,source_id,epoch,resource_id) REFERENCES lake.resources,
 FOREIGN KEY(tenant_id,source_id,epoch,captured) REFERENCES lake.publications,
 FOREIGN KEY(tenant_id,source_id,epoch,baseline) REFERENCES lake.publications,
 CHECK(baseline IS NULL OR baseline<captured)
);
CREATE TABLE lake.impact_disclosures(
 tenant_id uuid,source_id uuid,epoch bigint,actor_id uuid,decision_id uuid,resource_id uuid,version_id uuid,
 change_type text, conclusion text NOT NULL CHECK(conclusion IN ('REVIEW_REQUIRED','CHECK_WRITE')),
 approved_by uuid NOT NULL,valid_until timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,source_id,epoch,actor_id,decision_id,resource_id,version_id,change_type),
 FOREIGN KEY(tenant_id,source_id,epoch,actor_id,decision_id,resource_id,version_id)
 REFERENCES lake.developer_fields ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,approved_by) REFERENCES lake.principals
);
SELECT lake.isolate(('lake.'||t)::regclass) FROM unnest(ARRAY['developer_access','developer_fields','developer_work','impact_disclosures']) t;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['developer_access','developer_fields','developer_work','impact_disclosures'] LOOP
 EXECUTE format('CREATE POLICY own_decision ON lake.%I AS RESTRICTIVE TO lake_reader,lake_control
  USING(actor_id=current_setting(''lake.actor_id'')::uuid)',t);
 END LOOP;
END $$;
GRANT SELECT ON lake.developer_access,lake.developer_fields,lake.developer_work,lake.impact_disclosures TO lake_reader,lake_control;
CREATE FUNCTION lake.enforce_developer() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 UPDATE lake.sources SET developer_required=true WHERE tenant_id=NEW.tenant_id AND source_id=NEW.source_id;
 RETURN NULL;
END $$;
CREATE TRIGGER enforce_developer AFTER INSERT ON lake.developer_access FOR EACH ROW EXECUTE FUNCTION lake.enforce_developer();

CREATE FUNCTION lake.decision(src uuid,ep bigint) RETURNS uuid LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT d.decision_id FROM lake.developer_access d JOIN lake.source_connections sc USING(tenant_id,source_id)
 JOIN lake.connections c USING(tenant_id,connection_id)
 WHERE d.source_id=src AND d.epoch=ep AND d.actor_id=current_setting('lake.actor_id')::uuid
 AND NOT d.revoked AND d.verified_at<=statement_timestamp() AND d.valid_until>statement_timestamp()
 AND d.config_version=c.config_version AND c.config_version=c.verified_version AND c.verified_until>statement_timestamp()
$$;
REVOKE ALL ON FUNCTION lake.decision FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.decision TO lake_reader,lake_control;

ALTER FUNCTION lake.read_resource RENAME TO internal_resource;
REVOKE EXECUTE ON FUNCTION lake.internal_resource FROM lake_api,lake_control;
CREATE FUNCTION lake.read_resource(workspace uuid,src uuid,ep bigint,rid uuid,rev bigint)
RETURNS TABLE(version_id uuid,fields jsonb,aliases jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT v.version_id,f.data,CASE WHEN gated THEN '[]'::jsonb ELSE v.aliases END
 FROM lake.internal_resource(workspace,src,ep,rid,rev) v
 JOIN lake.sources s ON s.source_id=src
 CROSS JOIN LATERAL (SELECT s.developer_required OR
   (s.provider='servicenow' AND coalesce(current_setting('lake.developer',true),'')='strict') gated) mode
 LEFT JOIN lake.developer_fields d ON gated AND d.source_id=src AND d.epoch=ep AND d.resource_id=rid
   AND d.version_id=v.version_id AND d.decision_id=lake.decision(src,ep)
 CROSS JOIN LATERAL (
   SELECT jsonb_object_agg(k,val) data FROM jsonb_each(v.fields) e(k,val)
   WHERE NOT gated OR (k=ANY(d.allowed) AND (rev IS NULL OR d.history OR
       EXISTS(SELECT FROM lake.heads h WHERE h.source_id=src AND h.epoch=ep AND h.revision=rev)))
 ) f WHERE f.data IS NOT NULL
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.read_resource OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.read_resource FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.read_resource TO lake_api,lake_control;
