-- The API can manage only mappings on a live document owned by the current
-- tenant administrator. Read-only projection roles keep their existing policy.
CREATE POLICY own_admin_mapping ON lake.graph_mappings AS RESTRICTIVE FOR ALL TO lake_control
 USING (
  EXISTS(SELECT FROM lake.documents d JOIN lake.principals a ON
    (a.tenant_id,a.principal_id)=(d.tenant_id,d.owner_id)
    WHERE d.tenant_id=graph_mappings.tenant_id AND d.source_id=graph_mappings.source_id
      AND d.owner_id=current_setting('lake.actor_id')::uuid AND NOT d.deleted
      AND a.administrator AND NOT a.locked)
 );
GRANT SELECT,INSERT,DELETE ON lake.graph_mappings TO lake_control;
