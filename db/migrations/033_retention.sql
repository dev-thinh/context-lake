-- No automatic expiry. Operations staff explicitly release retired files after checking retention and holds.
ALTER TABLE lake.documents ADD COLUMN purge_after timestamptz, ADD COLUMN held boolean NOT NULL DEFAULT true;
GRANT SELECT,DELETE ON lake.field_objects TO lake_worker;
CREATE POLICY retired_file_cleanup ON lake.field_objects AS RESTRICTIVE FOR DELETE TO lake_worker
 USING(EXISTS(SELECT FROM lake.documents d JOIN lake.sources s USING(tenant_id,source_id)
 WHERE d.source_id=field_objects.source_id AND d.deleted AND NOT d.held AND d.purge_after<=clock_timestamp()
 AND s.status='retired' AND s.provider='file'));
CREATE TABLE lake.object_gc (
 tenant_id uuid,source_id uuid,epoch bigint,digest lake.digest32,
 ready_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '7 days',
 PRIMARY KEY(tenant_id,source_id,epoch,digest),
 FOREIGN KEY(tenant_id,source_id,epoch) REFERENCES lake.source_epochs
);
SELECT lake.isolate('lake.object_gc');
GRANT SELECT,INSERT,UPDATE,DELETE ON lake.object_gc TO lake_worker;
