-- Reuse plans for per-resource permission checks. Only plans are cached.
-- Re-evaluate all ACLs and the actor's developer decision on every read.
CREATE OR REPLACE FUNCTION lake.internal_resource(workspace uuid, src uuid, ep bigint, rid uuid, rev bigint)
RETURNS TABLE(version_id uuid, fields jsonb, aliases jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog
 SET enable_nestloop=on SET jit=off SET plan_cache_mode=force_generic_plan AS $$
#variable_conflict use_column
BEGIN
 RETURN QUERY
  WITH actor AS (SELECT nullif(current_setting('lake.actor_id',true),'')::uuid AS id)
  SELECT v.version_id, visible.fields,
    coalesce((SELECT jsonb_agg(a.display_value ORDER BY a.namespace,a.alias_key) FROM lake.aliases a
      WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id,a.version_id)
        =(v.tenant_id,v.source_id,v.epoch,v.resource_id,v.version_id)
      AND visible.fields ? a.namespace AND visible.fields->>a.namespace=a.display_value),'[]'::jsonb)
  FROM lake.resources r
  JOIN lake.sources s USING(tenant_id,source_id)
  JOIN lake.resource_versions v USING(tenant_id,source_id,epoch,resource_id)
  JOIN lake.source_grants g USING(tenant_id,source_id)
  JOIN lake.memberships m USING(tenant_id,workspace_id,principal_id)
  JOIN lake.resource_acl original ON (original.tenant_id,original.source_id,original.epoch,original.resource_id)
    =(v.tenant_id,v.source_id,v.epoch,v.resource_id) AND original.acl_version=coalesce((
      SELECT a.acl_version FROM lake.revision_acl a
      WHERE (a.tenant_id,a.source_id,a.epoch,a.resource_id)=(v.tenant_id,v.source_id,v.epoch,v.resource_id)
        AND a.revision>=v.valid_from AND (rev IS NULL OR a.revision<=rev)
      ORDER BY a.revision DESC LIMIT 1),v.acl_version)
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
    END;
END
$$;
CREATE OR REPLACE FUNCTION lake.read_resource(workspace uuid,src uuid,ep bigint,rid uuid,rev bigint)
RETURNS TABLE(version_id uuid,fields jsonb,aliases jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog
 SET enable_nestloop=on SET jit=off SET plan_cache_mode=force_generic_plan AS $$
#variable_conflict use_column
BEGIN
 RETURN QUERY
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
 ) f WHERE f.data IS NOT NULL;
END
$$;
CREATE OR REPLACE FUNCTION lake.decision(src uuid,ep bigint) RETURNS uuid LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 RETURN (SELECT d.decision_id FROM lake.developer_access d JOIN lake.source_connections sc USING(tenant_id,source_id)
 JOIN lake.connections c USING(tenant_id,connection_id)
 WHERE d.source_id=src AND d.epoch=ep AND d.actor_id=current_setting('lake.actor_id')::uuid
 AND NOT d.revoked AND d.verified_at<=statement_timestamp() AND d.valid_until>statement_timestamp()
 AND d.config_version=c.config_version AND c.config_version=c.verified_version AND c.verified_until>statement_timestamp());
END
$$;
