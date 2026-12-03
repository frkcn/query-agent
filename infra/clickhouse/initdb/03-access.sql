-- Database-level guardrails: the boundary is the role, not the prompt and not the parser.
-- Every limit lives in the profile and is locked with a READONLY constraint, so a query cannot
-- raise it. readonly = 2 forbids writes and DDL but lets the client send harmless settings.
CREATE SETTINGS PROFILE agent_ro SETTINGS
    readonly = 2,
    max_execution_time = 30 READONLY,
    max_result_rows = 10000 READONLY,
    result_overflow_mode = 'throw' READONLY,
    max_bytes_to_read = 5000000000 READONLY,
    max_threads = 2 READONLY,
    max_memory_usage = 2000000000 READONLY,
    allow_ddl = 0 READONLY,
    allow_introspection_functions = 0 READONLY;

-- Dev-only passwords, mirrored in .env (CH_TENANT_ACME_PASSWORD, CH_TENANT_GLOBEX_PASSWORD).
CREATE USER tenant_acme IDENTIFIED WITH sha256_password BY 'acme_dev' SETTINGS PROFILE 'agent_ro';
CREATE USER tenant_globex IDENTIFIED WITH sha256_password BY 'globex_dev' SETTINGS PROFILE 'agent_ro';

-- SELECT on the analytics tables only. No URL/S3/REMOTE/FILE sources, so table functions like
-- url() fail with ACCESS_DENIED even if a query gets past every other check.
GRANT SELECT ON analytics.* TO tenant_acme, tenant_globex;

CREATE ROW POLICY acme_customers ON analytics.customers FOR SELECT USING tenant = 'acme' TO tenant_acme;
CREATE ROW POLICY acme_products  ON analytics.products  FOR SELECT USING tenant = 'acme' TO tenant_acme;
CREATE ROW POLICY acme_orders    ON analytics.orders    FOR SELECT USING tenant = 'acme' TO tenant_acme;
CREATE ROW POLICY acme_events    ON analytics.events    FOR SELECT USING tenant = 'acme' TO tenant_acme;

CREATE ROW POLICY globex_customers ON analytics.customers FOR SELECT USING tenant = 'globex' TO tenant_globex;
CREATE ROW POLICY globex_products  ON analytics.products  FOR SELECT USING tenant = 'globex' TO tenant_globex;
CREATE ROW POLICY globex_orders    ON analytics.orders    FOR SELECT USING tenant = 'globex' TO tenant_globex;
CREATE ROW POLICY globex_events    ON analytics.events    FOR SELECT USING tenant = 'globex' TO tenant_globex;

-- The gateway's operations user: kills a tenant's running query by query_id (Stop) and reads
-- the query log for audits and tests. It cannot read tenant data.
CREATE USER gateway_ops IDENTIFIED WITH sha256_password BY 'ops_dev';
GRANT KILL QUERY ON *.* TO gateway_ops;
GRANT SYSTEM FLUSH LOGS ON *.* TO gateway_ops;
GRANT SELECT ON system.processes TO gateway_ops;
GRANT SELECT ON system.query_log TO gateway_ops;

-- Known gap (ClickHouse 25.8): a SETTINGS clause inside a subquery overrides the profile values
-- above, READONLY constraints and readonly = 1 included. So (1) the gateway's static check
-- rejects SETTINGS anywhere, (2) the gateway kills any query running past 35 s, and (3) this
-- quota is a server-side backstop that no query setting can raise.
CREATE QUOTA agent_quota
    FOR INTERVAL 1 minute MAX execution_time = 120, queries = 300, read_rows = 2000000000
    TO tenant_acme, tenant_globex;
