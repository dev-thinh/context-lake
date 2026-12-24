-- Periods are UTC. Settlements belong to the original hold, even after rollover.
CREATE TABLE lake.quotas(
 tenant_id uuid REFERENCES lake.tenants, quota_id uuid DEFAULT gen_random_uuid(),
 scope_type text NOT NULL CHECK(scope_type IN ('tenant','workspace','principal')),
 scope_id uuid NOT NULL, unit text NOT NULL CHECK(unit IN ('tokens','upload_bytes','publish_bytes','session_bytes')),
 period text NOT NULL CHECK(period IN ('day','month')),
 ceiling bigint NOT NULL CHECK(ceiling BETWEEN 0 AND 9007199254740991),
 etag uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(tenant_id,quota_id), UNIQUE(tenant_id,scope_type,scope_id,unit,period)
);
CREATE TABLE lake.usage_holds(
 tenant_id uuid REFERENCES lake.tenants, logical_key text,
 actor_id uuid, workspace_id uuid, unit text NOT NULL, amount bigint NOT NULL CHECK(amount>0),
 started_at timestamptz NOT NULL, price_version text NOT NULL, fingerprint text NOT NULL,
 PRIMARY KEY(tenant_id,logical_key),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES lake.principals,
 FOREIGN KEY(tenant_id,workspace_id) REFERENCES lake.workspaces
);
CREATE INDEX usage_window ON lake.usage_holds(tenant_id,unit,started_at);
CREATE TABLE lake.usage_outbox(
 tenant_id uuid, logical_key text, state text NOT NULL DEFAULT 'held'
 CHECK(state IN ('held','dispatched','uncertain','closed')),
 transaction_id uuid NOT NULL DEFAULT gen_random_uuid(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,logical_key), UNIQUE(tenant_id,transaction_id),
 FOREIGN KEY(tenant_id,logical_key) REFERENCES lake.usage_holds
);
CREATE TABLE lake.postings(
 tenant_id uuid, logical_key text, actual bigint NOT NULL CHECK(actual>=0),
 reconciled boolean NOT NULL, posted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,logical_key), FOREIGN KEY(tenant_id,logical_key) REFERENCES lake.usage_holds
);
SELECT lake.isolate(('lake.'||t)::regclass) FROM unnest(ARRAY['quotas','usage_holds','usage_outbox','postings']) t;
GRANT SELECT,INSERT ON lake.quotas,lake.usage_holds,lake.usage_outbox,lake.postings TO lake_control,lake_worker;
GRANT UPDATE(ceiling,etag) ON lake.quotas TO lake_control;
GRANT UPDATE(state,updated_at) ON lake.usage_outbox TO lake_control,lake_worker;

-- The global counter contains no tenant data. Only the accounting function can change it.
CREATE TABLE lake.system_meter(
 tenant_id uuid DEFAULT '00000000-0000-0000-0000-000000000000' CHECK(tenant_id='00000000-0000-0000-0000-000000000000'),
 unit text, day date, allocated bigint NOT NULL CHECK(allocated>=0), ceiling bigint NOT NULL,
 PRIMARY KEY(tenant_id,unit,day)
);
ALTER TABLE lake.system_meter ENABLE ROW LEVEL SECURITY;
ALTER TABLE lake.system_meter FORCE ROW LEVEL SECURITY;
CREATE POLICY aggregate_only ON lake.system_meter TO lake_reader USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE(allocated) ON lake.system_meter TO lake_reader;
CREATE FUNCTION lake.meter(u text, at_time timestamptz, delta bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE d date := (at_time AT TIME ZONE 'UTC')::date;
BEGIN
 INSERT INTO lake.system_meter(unit,day,allocated,ceiling)
 VALUES(u,d,0,CASE WHEN u='tokens' THEN 1000000000 ELSE 107374182400 END) ON CONFLICT DO NOTHING;
 UPDATE lake.system_meter SET allocated=allocated+delta WHERE unit=u AND day=d AND allocated+delta BETWEEN 0 AND ceiling;
 RETURN FOUND;
END $$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.meter OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.meter FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.meter TO lake_control,lake_worker;

CREATE VIEW lake.balances WITH(security_invoker=true) AS
 SELECT q.*,b.start_at,b.start_at+CASE period WHEN 'day' THEN interval '1 day' ELSE interval '1 month' END reset_at,
 totals.used,totals.reserved,q.ceiling-totals.used-totals.reserved available
 FROM lake.quotas q CROSS JOIN LATERAL (
   SELECT date_trunc(q.period,statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' start_at
 ) b CROSS JOIN LATERAL (
   SELECT coalesce(sum(p.actual),0) used, coalesce(sum(h.amount) FILTER(WHERE p.actual IS NULL),0) reserved
   FROM lake.usage_holds h LEFT JOIN lake.postings p USING(tenant_id,logical_key)
   WHERE h.tenant_id=q.tenant_id AND h.unit=q.unit AND h.started_at>=b.start_at
   AND (q.scope_type='tenant' OR (q.scope_type='workspace' AND h.workspace_id=q.scope_id)
      OR (q.scope_type='principal' AND h.actor_id=q.scope_id))
 ) totals;
GRANT SELECT ON lake.balances TO lake_control,lake_worker;
ALTER TABLE lake.enrichment DROP CONSTRAINT enrichment_index_state_check,
 ADD CHECK(index_state IN ('pending','ready','failed','skipped','quota'));
