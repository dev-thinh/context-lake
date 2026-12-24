-- Skip sources awaiting personal verification before taking a planner row lock.
-- Only expose the current actor's eligibility. Each input still goes through
-- the full version, workspace, and field checks of lake.embedding_inputs.
CREATE FUNCTION lake.has_developer_decision(src uuid, ep bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT lake.decision(src,ep) IS NOT NULL
$$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.has_developer_decision OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.has_developer_decision FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.has_developer_decision TO lake_worker;
