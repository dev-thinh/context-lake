CREATE TABLE lake.submissions(
 tenant_id uuid, submission_id uuid DEFAULT gen_random_uuid(),owner_id uuid NOT NULL,
 document_id uuid NOT NULL,version bigint NOT NULL,workspace_id uuid NOT NULL,
 sections jsonb NOT NULL, fingerprint text NOT NULL, bytes bigint NOT NULL CHECK(bytes>0),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','queued','published','rejected','stale','failed')),
 reviewer uuid,reason text,source_id uuid,etag uuid NOT NULL DEFAULT gen_random_uuid(),
 created_at timestamptz DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,submission_id),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES lake.principals,
 FOREIGN KEY(tenant_id,document_id) REFERENCES lake.documents,
 FOREIGN KEY(tenant_id,workspace_id) REFERENCES lake.workspaces,
 FOREIGN KEY(tenant_id,source_id) REFERENCES lake.sources,
 FOREIGN KEY(tenant_id,reviewer) REFERENCES lake.principals,
 CHECK(reviewer<>owner_id)
);
SELECT lake.isolate('lake.submissions');
CREATE POLICY review_access ON lake.submissions AS RESTRICTIVE TO lake_control USING(
 owner_id=current_setting('lake.actor_id')::uuid OR EXISTS(
 SELECT FROM lake.memberships m WHERE m.workspace_id=submissions.workspace_id
 AND m.principal_id=current_setting('lake.actor_id')::uuid AND m.role_name='manager'
 AND (m.expires_at IS NULL OR m.expires_at>clock_timestamp()))
);
GRANT SELECT,INSERT,UPDATE(state,reviewer,reason,etag) ON lake.submissions TO lake_control;
GRANT SELECT,UPDATE(state,source_id,etag) ON lake.submissions TO lake_worker;
CREATE INDEX review_queue ON lake.submissions(tenant_id,created_at) WHERE state='queued';
CREATE FUNCTION lake.invalidate_review() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 UPDATE lake.submissions SET state='stale',etag=gen_random_uuid()
 WHERE tenant_id=NEW.tenant_id AND document_id=NEW.document_id AND state='pending'
 AND (NEW.deleted OR version<>NEW.revision);
 RETURN NULL;
END $$;
CREATE TRIGGER invalidate_review AFTER UPDATE OF revision,deleted ON lake.documents
 FOR EACH ROW EXECUTE FUNCTION lake.invalidate_review();

CREATE FUNCTION lake.sections(doc uuid) RETURNS TABLE(section_id uuid,body jsonb,locator text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT v.resource_id,v.fields->'body',v.locator FROM lake.visible_graph_nodes(doc,true) v
 WHERE v.document_id=doc AND v.fields ? 'body'
 ORDER BY substring(v.locator from '#L([0-9]+)')::int,v.resource_id
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.sections OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.sections FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.sections,lake.read_resource,lake.object_ref,lake.remote_ref TO lake_control;
