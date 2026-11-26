-- V003__etl_runs_skipped.sql
-- Allow status 'skipped' in meta.etl_runs: a transform with no staging changes since the
-- last successful one logs a skipped row instead of running.
-- Run as dw_migrator, same psql invocation as V001. Apply BEFORE deploying the ETL code
-- that writes 'skipped', or a skipped transform fails on this constraint.

SET ROLE dw_owner;

ALTER TABLE meta.etl_runs DROP CONSTRAINT etl_runs_status_check;
ALTER TABLE meta.etl_runs ADD CONSTRAINT etl_runs_status_check
    CHECK (status IN ('running', 'success', 'failed', 'skipped'));

INSERT INTO meta.schema_migrations (version) VALUES ('V003');
