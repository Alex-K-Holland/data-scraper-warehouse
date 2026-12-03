-- Local warehouse for development, on a DISPOSABLE Postgres 17 (e.g. a container); not used in
-- production, where the roles and schemas were created by hand (docs/architecture.md). Run as a
-- superuser in a new database `dw`, then apply migrations/V*.sql in order (README: Run locally).
-- Passwords are for a local throwaway cluster only.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dw_owner')    THEN CREATE ROLE dw_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dw_migrator') THEN CREATE ROLE dw_migrator LOGIN PASSWORD 'local' IN ROLE dw_owner; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'etl_writer')  THEN CREATE ROLE etl_writer LOGIN PASSWORD 'local'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'analyst_ro')  THEN CREATE ROLE analyst_ro LOGIN PASSWORD 'local'; END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS staging AUTHORIZATION dw_owner;
CREATE SCHEMA IF NOT EXISTS core    AUTHORIZATION dw_owner;
CREATE SCHEMA IF NOT EXISTS mart    AUTHORIZATION dw_owner;
CREATE SCHEMA IF NOT EXISTS meta    AUTHORIZATION dw_owner;
GRANT USAGE ON SCHEMA staging, core, meta TO etl_writer;
GRANT USAGE ON SCHEMA core, mart TO analyst_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE dw_owner IN SCHEMA staging, core, meta
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO etl_writer;
ALTER DEFAULT PRIVILEGES FOR ROLE dw_owner IN SCHEMA staging, core, meta
      GRANT USAGE, SELECT ON SEQUENCES TO etl_writer;
ALTER DEFAULT PRIVILEGES FOR ROLE dw_owner IN SCHEMA core GRANT SELECT ON TABLES TO analyst_ro;

-- meta.etl_runs predates the migrations (created with the schemas on the production host); V003
-- later widens its status check. Same definition as the integration tests' bootstrap.
SET ROLE dw_owner;
CREATE TABLE IF NOT EXISTS meta.etl_runs (
    run_id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source      text NOT NULL,
    started_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    status      text NOT NULL DEFAULT 'running'
                CHECK (status IN ('running', 'success', 'failed')),
    rows_loaded bigint,
    params      jsonb,
    error       text
);
RESET ROLE;
