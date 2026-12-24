ALTER TABLE lake.workspaces ADD COLUMN personal boolean NOT NULL DEFAULT false;
UPDATE lake.workspaces w SET personal=true FROM lake.documents d
 WHERE d.tenant_id=w.tenant_id AND d.document_id=w.workspace_id;
GRANT UPDATE(personal) ON lake.workspaces TO lake_control;
CREATE FUNCTION lake.private_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='documents' THEN
   UPDATE lake.workspaces SET personal=true WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.document_id;
 ELSIF EXISTS(SELECT FROM lake.workspaces WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND personal) THEN
   RAISE EXCEPTION 'private workspace' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_document AFTER INSERT ON lake.documents FOR EACH ROW EXECUTE FUNCTION lake.private_workspace();
CREATE TRIGGER protect_invitation BEFORE INSERT ON lake.invitations FOR EACH ROW EXECUTE FUNCTION lake.private_workspace();

ALTER TABLE lake.memberships ADD COLUMN etag uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE lake.workspace_sources ADD COLUMN etag uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE lake.source_grants ADD COLUMN grant_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE lake.actions ADD COLUMN grant_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE lake.sources ADD COLUMN etag uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE lake.streams ADD COLUMN paused boolean NOT NULL DEFAULT false,
 ADD COLUMN reconcile_seconds integer NOT NULL DEFAULT 86400 CHECK(reconcile_seconds>=3600);
ALTER TABLE lake.probes ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE lake.discovery ADD COLUMN unavailable jsonb NOT NULL DEFAULT '[]';
GRANT SELECT ON lake.audit,lake.heads TO lake_control;
-- Resolve provider IDs only after intersecting current and original field ACLs.
CREATE FUNCTION lake.refresh_targets(src uuid, ep bigint, ids uuid[])
RETURNS TABLE(resource_id uuid,external_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT DISTINCT r.resource_id,r.external_id
 FROM lake.resources r JOIN lake.source_grants g USING(tenant_id,source_id)
 WHERE r.source_id=src AND r.epoch=ep AND r.resource_id=ANY(ids)
 AND g.principal_id=current_setting('lake.actor_id')::uuid
 AND EXISTS(SELECT FROM lake.read_resource(g.workspace_id,r.source_id,r.epoch,r.resource_id,NULL))
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.refresh_targets OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.refresh_targets FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.refresh_targets TO lake_control;
GRANT SELECT(tenant_id,source_id,epoch,enrichment_revision) ON lake.enrichment TO lake_control;
GRANT DELETE ON lake.workspace_sources TO lake_control;
GRANT UPDATE(etag,selection,selector_key) ON lake.sources TO lake_control;

-- Every enqueue is tracked against its watermark. A running scan can finish
-- while another signal is pending. Do not mark the latter published early.
CREATE TABLE lake.run_history(
 tenant_id uuid, operation_id uuid DEFAULT gen_random_uuid(), source_id uuid NOT NULL,
 epoch bigint NOT NULL, watermark bigint NOT NULL, mode text NOT NULL,
 state text NOT NULL, fault text, revision bigint, coverage text,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz,
 PRIMARY KEY(tenant_id,operation_id),
 FOREIGN KEY(tenant_id,source_id,epoch) REFERENCES lake.source_epochs
);
CREATE INDEX run_source ON lake.run_history(tenant_id,source_id,started_at DESC);
CREATE INDEX unfinished_runs ON lake.run_history(tenant_id,source_id) WHERE finished_at IS NULL;
SELECT lake.isolate('lake.run_history');
GRANT SELECT,INSERT,UPDATE ON lake.run_history TO lake_control,lake_worker;
CREATE FUNCTION lake.record_run() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE published bigint; quality text;
BEGIN
 UPDATE lake.run_history SET state='cancelled',finished_at=clock_timestamp()
 WHERE tenant_id=NEW.tenant_id AND source_id=NEW.source_id AND epoch<>NEW.epoch AND finished_at IS NULL;
 IF TG_OP='INSERT' OR NEW.epoch<>OLD.epoch OR NEW.received>OLD.received OR
     (OLD.stage IN ('failed','cancelled') AND NEW.stage='queued') THEN
   INSERT INTO lake.run_history(tenant_id,source_id,epoch,watermark,mode,state)
   VALUES (NEW.tenant_id,NEW.source_id,NEW.epoch,NEW.received,
      CASE WHEN TG_OP='INSERT' OR NEW.epoch<>OLD.epoch THEN 'initial'
      WHEN NEW.force_full THEN 'full' WHEN NEW.requested_id IS NOT NULL THEN 'refresh' ELSE 'delta' END,'queued');
 END IF;
 IF TG_OP='UPDATE' AND NEW.finished>OLD.finished THEN
   SELECT revision INTO published FROM lake.heads WHERE tenant_id=NEW.tenant_id AND source_id=NEW.source_id AND epoch=NEW.epoch;
   SELECT CASE WHEN bool_and(coverage='complete') THEN 'complete' ELSE 'partial' END INTO quality
     FROM lake.sync_parts WHERE tenant_id=NEW.tenant_id AND source_id=NEW.source_id AND epoch=NEW.epoch;
   UPDATE lake.run_history SET state=CASE WHEN quality='partial' THEN 'partial'
     WHEN published IS NULL THEN 'succeeded' ELSE 'published' END, revision=published,coverage=quality,
     finished_at=clock_timestamp(),fault=NULL
     WHERE tenant_id=NEW.tenant_id AND source_id=NEW.source_id AND finished_at IS NULL AND watermark<=NEW.finished;
 END IF;
 IF TG_OP='UPDATE' AND (NEW.stage<>OLD.stage OR NEW.fault IS DISTINCT FROM OLD.fault) AND NEW.stage<>'complete' THEN
   UPDATE lake.run_history SET state=NEW.stage,fault=NEW.fault,
     finished_at=CASE WHEN NEW.stage IN ('failed','cancelled') THEN clock_timestamp() END
     WHERE tenant_id=NEW.tenant_id AND source_id=NEW.source_id AND finished_at IS NULL;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER stream_history AFTER INSERT OR UPDATE ON lake.streams FOR EACH ROW EXECUTE FUNCTION lake.record_run();
INSERT INTO lake.run_history(tenant_id,source_id,epoch,watermark,mode,state,fault,finished_at)
 SELECT tenant_id,source_id,epoch,received,'initial',CASE WHEN stage='complete' THEN 'succeeded' ELSE stage END,
 fault,CASE WHEN stage IN ('complete','failed','cancelled') THEN clock_timestamp() END FROM lake.streams;
