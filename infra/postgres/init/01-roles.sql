-- Runs once, as the postgres superuser, on first container start.
-- qa_owner: owns every object, runs migrations and seed. Subject to RLS (tables use FORCE).
-- app_user: runtime role for api and worker. Never superuser, never BYPASSRLS.
-- qa_maint: owns the few SECURITY DEFINER functions that must see across tenants (reaper).
CREATE ROLE qa_owner LOGIN PASSWORD 'qa_owner_dev';
CREATE ROLE app_user LOGIN PASSWORD 'app_user_dev' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE qa_maint NOLOGIN BYPASSRLS;
-- Lets qa_owner hand function ownership to qa_maint in migrations. Role attributes such as
-- BYPASSRLS are not inherited through membership.
GRANT qa_maint TO qa_owner;

CREATE DATABASE queryagent OWNER qa_owner;
CREATE DATABASE queryagent_test OWNER qa_owner;
