-- The whole tenant security model, in one file.
--
-- * Every tenant table: RLS ENABLE + FORCE, policy org_id = app_current_org().
--   FORCE makes the table owner (qa_owner) subject to RLS too.
-- * app.org_id is set per transaction by withTenant() with set_config(..., true).
--   With no tenant set, app_current_org() is NULL, so every policy matches nothing (fail closed).
-- * app_user (runtime role) is never superuser and never BYPASSRLS.
-- * New tenant tables need: RLS block below + explicit grants. A test checks pg_class flags.

CREATE FUNCTION app_current_org() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION app_current_user() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'data_sources', 'conversations', 'messages', 'runs', 'run_events',
    'tool_calls', 'approvals', 'query_results', 'audit_log'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org())',
      t
    );
  END LOOP;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON
  data_sources, conversations, messages, runs, tool_calls, approvals, query_results
  TO app_user;
--> statement-breakpoint
-- Append-only: no UPDATE or DELETE for the runtime role.
GRANT SELECT, INSERT ON run_events, audit_log TO app_user;
--> statement-breakpoint
-- Identity tables (better-auth): global, no RLS. Membership is checked in the API per request.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "user", session, account, verification, organization, member, invitation
  TO app_user;
--> statement-breakpoint
CREATE FUNCTION runs_terminal_immutable() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.status IN ('completed', 'failed', 'cancelled', 'timed_out')
     AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'terminal run % is immutable (% -> %)', OLD.id, OLD.status, NEW.status
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER runs_terminal_immutable BEFORE UPDATE ON runs
  FOR EACH ROW EXECUTE FUNCTION runs_terminal_immutable();
--> statement-breakpoint
-- The reaper must see stale runs across tenants. It gets ids only, from one narrow
-- SECURITY DEFINER function owned by qa_maint (BYPASSRLS, NOLOGIN). All mutations then go
-- through withTenant(org_id). The worker never holds a BYPASSRLS connection.
CREATE SCHEMA maint;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA maint TO qa_maint;
--> statement-breakpoint
GRANT USAGE ON SCHEMA maint TO app_user;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO qa_maint;
--> statement-breakpoint
GRANT SELECT ON runs TO qa_maint;
--> statement-breakpoint
CREATE FUNCTION maint.reaper_candidates(p_queued_after interval DEFAULT '30 seconds')
  RETURNS TABLE (run_id uuid, org_id uuid, status run_status, attempt int)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT id, org_id, status, attempt FROM runs
    WHERE (status IN ('running', 'cancelling') AND lease_until < now())
       OR (status = 'queued' AND updated_at < now() - p_queued_after)
    ORDER BY updated_at
    LIMIT 100
  $$;
--> statement-breakpoint
ALTER FUNCTION maint.reaper_candidates(interval) OWNER TO qa_maint;
--> statement-breakpoint
REVOKE ALL ON FUNCTION maint.reaper_candidates(interval) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION maint.reaper_candidates(interval) TO app_user;
