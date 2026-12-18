DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['lake_api','lake_worker','lake_reader'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',r);
    ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname=r AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcanlogin)) THEN
      RAISE EXCEPTION 'Unsafe runtime role';
    END IF;
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA lake TO lake_api,lake_worker,lake_reader;

CREATE FUNCTION lake.isolate(tab regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',tab);
  EXECUTE format($policy$
    CREATE POLICY tenant_isolation ON %s
    USING (tenant_id=nullif(current_setting('lake.tenant_id',true),'')::uuid
       AND nullif(current_setting('lake.actor_id',true),'')::uuid IS NOT NULL)
    WITH CHECK (tenant_id=nullif(current_setting('lake.tenant_id',true),'')::uuid
       AND nullif(current_setting('lake.actor_id',true),'')::uuid IS NOT NULL)
  $policy$,tab);
END $$;
REVOKE ALL ON FUNCTION lake.isolate FROM PUBLIC;
SELECT lake.isolate(('lake.'||t.tablename)::regclass) FROM pg_tables t WHERE schemaname='lake';
GRANT SELECT ON lake.tenants,lake.workspaces,lake.memberships,lake.principals TO lake_worker,lake_reader;
GRANT UPDATE(authz_version) ON lake.tenants TO lake_worker;
