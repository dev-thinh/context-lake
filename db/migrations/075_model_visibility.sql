-- Recheck the field, selected version and granted workspace before a
-- developer-scoped input is planned, dispatched, or bound to a vector.
GRANT EXECUTE ON FUNCTION lake.read_resource TO lake_worker;
ALTER VIEW lake.embedding_inputs RENAME TO candidate_inputs;
CREATE VIEW lake.embedding_inputs WITH(security_invoker=true) AS
 SELECT i.* FROM lake.candidate_inputs i JOIN lake.sources s USING(tenant_id,source_id)
 WHERE NOT s.developer_required AND (s.provider='file' OR coalesce(current_setting('lake.developer',true),'')<>'strict')
 OR EXISTS(
   SELECT FROM lake.chunks c JOIN lake.source_grants g USING(tenant_id,source_id)
   CROSS JOIN LATERAL lake.read_resource(g.workspace_id,c.source_id,c.epoch,c.resource_id,NULL) v
   WHERE (c.tenant_id,c.source_id,c.epoch,c.occurrence_id)=(i.tenant_id,i.source_id,i.epoch,i.occurrence_id)
   AND g.principal_id=current_setting('lake.actor_id')::uuid AND v.version_id=c.version_id AND v.fields ? c.field_name
 );
GRANT SELECT ON lake.embedding_inputs TO lake_worker,lake_reader;
