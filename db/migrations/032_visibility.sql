-- P1 read_resource and object_ref run as lake_reader. Old pins must obey current scope.
CREATE POLICY document_owner ON lake.sources AS RESTRICTIVE FOR SELECT TO lake_reader USING (
 NOT EXISTS(SELECT FROM lake.documents d WHERE d.source_id=sources.source_id AND
  (d.deleted OR d.owner_id<>current_setting('lake.actor_id')::uuid))
);
CREATE POLICY published_scope ON lake.resource_versions AS RESTRICTIVE FOR SELECT TO lake_reader USING (
 NOT EXISTS(SELECT FROM lake.streams s WHERE s.source_id=resource_versions.source_id)
 OR EXISTS(SELECT FROM lake.streams s JOIN lake.connections c USING(tenant_id,connection_id,config_version,probe_hash)
 JOIN lake.sync_parts p USING(tenant_id,source_id,epoch,fingerprint)
 WHERE s.source_id=resource_versions.source_id AND s.epoch=resource_versions.epoch
 AND p.partition=resource_versions.evidence->>'partition' AND p.coverage='complete')
);
