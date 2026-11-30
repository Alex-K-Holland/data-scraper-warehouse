-- V006__website_marts.sql
-- Website marts (Phase 2): materialized views over core, refreshed by the transform, plus two
-- plain views. Run as dw_migrator, same psql invocation as V001 (single transaction, -1). The MVs
-- are created WITH DATA, so applying this takes about as long as building them (~1 min on dw).
--
-- * mv_outside_state_period    state x loss period (+ 'ALL' rollups), loss years 1986+: the
--                              headline (analytics/headline/01_outside_declared_by_state_period.sql)
--                              plus is_small_cell and paid sums.
-- * mv_county_year_flood       county x year, all years (is_reliable_period = year >= 1986);
--                              statewide/unknown locations (county '000') excluded.
-- * mv_disaster_county_claims  disaster x county, matched claims only.
-- * mv_undeclared_flood_events county x loss date with >= 10 outside claims, and the nearest
--                              flood-relevant declaration in that county (gap logic as in
--                              analytics/headline/02_near_miss_sensitivity.sql).
-- * v_disaster_claims          gains is_flood_relevant, flood_relevance_reason,
--                              incident_begin_date, incident_end_date (appended).
-- * v_data_freshness           last successful ingest / transform and record counts. It reads
--                              meta and staging with dw_owner's rights, so analyst_ro (no access
--                              to meta/staging) sees only these aggregates.
-- * v_county_year_summary      DROPPED: superseded by mv_county_year_flood; nothing consumes it.
--
-- Definitions: matched = fct_nfip_claim.disaster_key IS NOT NULL (flood-relevant DR/EM only,
-- V005); outside = not matched and the location has a county (county_fips <> '000');
-- no_county = county '000' (statewide) or the Unknown member 00000.
--
-- Refresh: the transform's last step refreshes every MV in mart (CONCURRENTLY where it has a
-- unique index; all four do) as etl_writer, which gets MAINTAIN (PG 17) on each MV and USAGE on
-- mart, and nothing else there. The MVs stay owned by dw_owner.

SET ROLE dw_owner;

DROP VIEW mart.v_county_year_summary;

-- ---------------------------------------------------------------------------
CREATE MATERIALIZED VIEW mart.mv_outside_state_period AS
WITH c AS (
    SELECT coalesce(l.state_code, 'UN') AS state_code,
           CASE WHEN dt.year BETWEEN 1986 AND 1989 THEN '1986-89'
                WHEN dt.year >= 2020              THEN '2020-26'
                ELSE (dt.year / 10 * 10)::text || 's' END AS period,
           CASE WHEN f.disaster_key IS NOT NULL THEN 'matched'
                WHEN l.county_fips <> '000'     THEN 'outside'
                ELSE 'no_county' END AS bucket,
           f.total_paid
      FROM core.fct_nfip_claim f
      JOIN core.dim_location l ON l.location_key = f.location_key
      JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key
     WHERE dt.year >= 1986
)
SELECT coalesce(state_code, 'ALL') AS state,
       coalesce(period, 'ALL')     AS period,
       count(*)                                        AS claims,
       count(*) FILTER (WHERE bucket = 'matched')      AS matched,
       count(*) FILTER (WHERE bucket = 'outside')      AS outside,
       count(*) FILTER (WHERE bucket = 'no_county')    AS no_county,
       round(100.0 * count(*) FILTER (WHERE bucket = 'outside')
             / nullif(count(*) FILTER (WHERE bucket <> 'no_county'), 0), 1)        AS pct_outside_claims,
       round(100.0 * sum(total_paid) FILTER (WHERE bucket = 'outside')
             / nullif(sum(total_paid) FILTER (WHERE bucket <> 'no_county'), 0), 1) AS pct_outside_paid,
       round(sum(total_paid) FILTER (WHERE bucket = 'outside') / 1e6, 1)           AS outside_paid_musd,
       round(avg(total_paid) FILTER (WHERE bucket = 'matched'), 0)                 AS avg_paid_matched,
       round(avg(total_paid) FILTER (WHERE bucket = 'outside'), 0)                 AS avg_paid_outside,
       round(100.0 * count(*) FILTER (WHERE bucket = 'no_county') / nullif(count(*), 0), 1) AS pct_no_county,
       count(*) < 100                                                              AS is_small_cell,
       sum(total_paid)                                                             AS paid_total,
       coalesce(sum(total_paid) FILTER (WHERE bucket = 'matched'), 0)              AS paid_matched,
       coalesce(sum(total_paid) FILTER (WHERE bucket = 'outside'), 0)              AS paid_outside,
       coalesce(sum(total_paid) FILTER (WHERE bucket = 'no_county'), 0)            AS paid_no_county
  FROM c
 GROUP BY GROUPING SETS ((state_code, period), (state_code), (period), ());

CREATE UNIQUE INDEX ux_mv_outside_state_period ON mart.mv_outside_state_period (state, period);

-- ---------------------------------------------------------------------------
-- Claims by loss year; flood_declarations by the county's declaration year (fct_disaster_area).
CREATE MATERIALIZED VIEW mart.mv_county_year_flood AS
WITH c AS (
    SELECT f.location_key, dt.year,
           count(*)                                            AS claims,
           count(*) FILTER (WHERE f.disaster_key IS NOT NULL)  AS matched,
           sum(f.total_paid)                                   AS paid_total,
           sum(f.total_paid) FILTER (WHERE f.disaster_key IS NOT NULL) AS paid_matched
      FROM core.fct_nfip_claim f
      JOIN core.dim_date dt ON dt.date_key = f.loss_date_key
     GROUP BY 1, 2
), d AS (
    SELECT a.location_key, dt.year, count(DISTINCT a.disaster_key) AS flood_declarations
      FROM core.fct_disaster_area a
      JOIN core.dim_disaster dd ON dd.disaster_key = a.disaster_key AND dd.is_flood_relevant
      JOIN core.dim_date dt     ON dt.date_key = a.declaration_date_key
     GROUP BY 1, 2
)
SELECT l.fips5, l.state_code, l.county_name, year,
       year >= 1986                                              AS is_reliable_period,
       coalesce(c.claims, 0)                                     AS claims,
       coalesce(c.matched, 0)                                    AS matched,
       coalesce(c.claims - c.matched, 0)                         AS outside,
       coalesce(c.paid_total, 0)                                 AS paid_total,
       coalesce(c.paid_matched, 0)                               AS paid_matched,
       coalesce(c.paid_total, 0) - coalesce(c.paid_matched, 0)   AS paid_outside,
       coalesce(d.flood_declarations, 0)                         AS flood_declarations
  FROM c FULL JOIN d USING (location_key, year)
  JOIN core.dim_location l USING (location_key)
 WHERE l.county_fips <> '000';

CREATE UNIQUE INDEX ux_mv_county_year_flood ON mart.mv_county_year_flood (fips5, year);
CREATE INDEX ix_mv_county_year_flood_state ON mart.mv_county_year_flood (state_code, year);
CREATE INDEX ix_mv_county_year_flood_year  ON mart.mv_county_year_flood (year);

-- ---------------------------------------------------------------------------
CREATE MATERIALIZED VIEW mart.mv_disaster_county_claims AS
SELECT d.disaster_number, l.fips5, l.state_code, l.county_name,
       count(*)          AS claims,
       sum(f.total_paid) AS paid
  FROM core.fct_nfip_claim f
  JOIN core.dim_disaster d  ON d.disaster_key = f.disaster_key
  JOIN core.dim_location l  ON l.location_key = f.location_key
 GROUP BY d.disaster_number, l.fips5, l.state_code, l.county_name;

CREATE UNIQUE INDEX ux_mv_disaster_county_claims ON mart.mv_disaster_county_claims (disaster_number, fips5);
CREATE INDEX ix_mv_disaster_county_claims_fips5 ON mart.mv_disaster_county_claims (fips5);
CREATE INDEX ix_mv_disaster_county_claims_state ON mart.mv_disaster_county_claims (state_code);

-- ---------------------------------------------------------------------------
-- Nearest = smallest gap in days to a flood-relevant window (begin .. coalesce(end, begin + 30))
-- designated for the county, before or after; ties: DR, then earliest declared, then number.
-- NULL when no flood-relevant declaration ever designated the county.
CREATE MATERIALIZED VIEW mart.mv_undeclared_flood_events AS
WITH ev AS (
    SELECT f.location_key, dt.full_date AS loss_date, dt.year,
           count(*) AS claims, sum(f.total_paid) AS paid
      FROM core.fct_nfip_claim f
      JOIN core.dim_location l ON l.location_key = f.location_key
      JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key
     WHERE f.disaster_key IS NULL AND l.county_fips <> '000'
     GROUP BY 1, 2, 3
    HAVING count(*) >= 10
)
SELECT l.fips5, l.state_code, l.county_name, ev.loss_date,
       ev.year                         AS loss_year,
       ev.year >= 1986                 AS is_reliable_period,
       ev.claims, ev.paid,
       round(ev.paid / ev.claims, 2)   AS avg_paid,
       n.disaster_number               AS nearest_disaster_number,
       n.title                         AS nearest_title,
       n.gap_days
  FROM ev
  JOIN core.dim_location l ON l.location_key = ev.location_key
  LEFT JOIN LATERAL (
      SELECT d.disaster_number, d.title,
             greatest(d.incident_begin_date - ev.loss_date,
                      ev.loss_date - coalesce(d.incident_end_date, d.incident_begin_date + 30))
               AS gap_days
        FROM (SELECT DISTINCT a.disaster_key FROM core.fct_disaster_area a
               WHERE a.location_key = ev.location_key) a
        JOIN core.dim_disaster d ON d.disaster_key = a.disaster_key AND d.is_flood_relevant
       ORDER BY gap_days, (d.declaration_type = 'DR') DESC, d.declaration_date, d.disaster_number
       LIMIT 1) n ON true;

CREATE UNIQUE INDEX ux_mv_undeclared_flood_events ON mart.mv_undeclared_flood_events (fips5, loss_date);
CREATE INDEX ix_mv_undeclared_flood_events_state ON mart.mv_undeclared_flood_events (state_code, loss_year);
CREATE INDEX ix_mv_undeclared_flood_events_year  ON mart.mv_undeclared_flood_events (loss_year);
CREATE INDEX ix_mv_undeclared_flood_events_decl
    ON mart.mv_undeclared_flood_events (nearest_disaster_number);

-- ---------------------------------------------------------------------------
-- Same view with four columns appended (CREATE OR REPLACE keeps the existing ones and grants).
CREATE OR REPLACE VIEW mart.v_disaster_claims AS
SELECT d.disaster_number, d.declaration_string, d.declaration_type, d.incident_type, d.title,
       d.state_code, d.declaration_date,
       coalesce(c.claims, 0)     AS claims,
       coalesce(c.total_paid, 0) AS total_paid,
       d.is_flood_relevant, d.flood_relevance_reason,
       d.incident_begin_date, d.incident_end_date
  FROM core.dim_disaster d
  LEFT JOIN (SELECT disaster_key, count(*) AS claims, sum(total_paid) AS total_paid
               FROM core.fct_nfip_claim WHERE disaster_key IS NOT NULL
              GROUP BY 1) c USING (disaster_key);

-- ---------------------------------------------------------------------------
-- One row per OpenFEMA dataset. last_successful_ingest includes incremental runs that found
-- nothing new (the check itself is the freshness); fema_last_refresh is the newest lastRefresh
-- seen from the API (meta.watermarks); staging_records = records currently held.
CREATE VIEW mart.v_data_freshness AS
SELECT s.dataset,
       (SELECT max(r.finished_at) FROM meta.etl_runs r
         WHERE r.source = s.dataset AND r.status = 'success')          AS last_successful_ingest,
       w.last_refresh                                                   AS fema_last_refresh,
       (SELECT max(r.finished_at) FROM meta.etl_runs r
         WHERE r.source = 'transform' AND r.status = 'success')         AS last_successful_transform,
       s.staging_records,
       CASE s.dataset
            WHEN 'DisasterDeclarationsSummaries' THEN (SELECT count(*) FROM core.fct_disaster_area)
            WHEN 'NfipClaims'                    THEN (SELECT count(*) FROM core.fct_nfip_claim)
       END                                                              AS core_rows
  FROM (SELECT dataset, count(*) AS staging_records
          FROM staging.openfema_raw GROUP BY dataset) s
  LEFT JOIN meta.watermarks w ON w.dataset = s.dataset;

-- ---------------------------------------------------------------------------
-- Grants. analyst_ro: SELECT on everything in mart (the default privileges already cover new
-- objects created as dw_owner; restated). etl_writer: refresh only.
GRANT SELECT ON ALL TABLES IN SCHEMA mart TO analyst_ro;
GRANT USAGE ON SCHEMA mart TO etl_writer;
GRANT MAINTAIN ON mart.mv_outside_state_period, mart.mv_county_year_flood,
                  mart.mv_disaster_county_claims, mart.mv_undeclared_flood_events TO etl_writer;

INSERT INTO meta.schema_migrations (version) VALUES ('V006');
