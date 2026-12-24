-- A temporary file belongs to one bearer session. No fallback for an
-- earlier session when the user signs in again.
ALTER TABLE lake.session_files ADD COLUMN session_key text
 DEFAULT nullif(current_setting('lake.session_key',true),'');
CREATE POLICY own_session ON lake.session_files AS RESTRICTIVE TO lake_control
 USING(session_key IS NOT DISTINCT FROM nullif(current_setting('lake.session_key',true),''));
CREATE POLICY live_file ON lake.session_files AS RESTRICTIVE FOR SELECT TO lake_control
 USING(expires_at>statement_timestamp());

-- A revoked decision cannot be revived by merely extending its expiry.
CREATE FUNCTION lake.decision_changed() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.revoked AND NOT NEW.revoked OR
    OLD.sys_id<>NEW.sys_id OR OLD.valid_until<NEW.valid_until OR OLD.config_version<>NEW.config_version) THEN
   RAISE EXCEPTION 'replace the source decision' USING ERRCODE='23514';
 END IF;
 UPDATE lake.tenants SET authz_version=authz_version+1 WHERE tenant_id=coalesce(NEW.tenant_id,OLD.tenant_id);
 RETURN NULL;
END $$;
CREATE TRIGGER access_changed AFTER INSERT OR UPDATE OR DELETE ON lake.developer_access
 FOR EACH ROW EXECUTE FUNCTION lake.decision_changed();

-- Reviewers can no longer retrieve the frozen text after the decision.
-- Preserve references and fingerprint for provenance.
CREATE FUNCTION lake.clear_review() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.state IN ('rejected','stale','failed','published') THEN
   SELECT coalesce(jsonb_agg(s-'body'),'[]') INTO NEW.sections FROM jsonb_array_elements(OLD.sections) s;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clear_review BEFORE UPDATE OF state ON lake.submissions
 FOR EACH ROW EXECUTE FUNCTION lake.clear_review();
