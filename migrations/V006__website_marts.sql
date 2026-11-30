-- V006__website_marts.sql
-- Phase 2: split "outside" in the claim fact by whether a flood declaration was active elsewhere
-- in the state (designation gaps), and add the website marts: materialized views over core,
-- refreshed by the transform, plus two plain views.
-- Run as dw_migrator, same psql invocation as V001 (single transaction, -1). The backfill updates
-- every fct_nfip_claim row and the MVs are created WITH DATA: a few minutes on dw.
--
-- core.fct_nfip_claim:
-- * match_status (NOT NULL), computed by 04_fct_nfip_claim (backfilled here with the same rule):
--     matched                 disaster_key set: a flood-relevant DR/EM designating the claim's
--                             county covers the loss date (V005 rule, unchanged).
--     no_county               otherwise, if the location has no county (county_fips '000':
--                             statewide row, or the Unknown member 00000). No state check.
--     outside_state_declared  otherwise, if a flood-relevant DR/EM declared in the same state
--                             (any designated area, statewide '000' included) has a window
--                             begin .. coalesce(end, begin + 30) covering the loss date, inclusive.
--                             Likely a designation gap, or a county that was not designated.
--     outside_undeclared      otherwise.
-- * state_disaster_key: that state declaration for outside_state_declared (else NULL), chosen
--   with the county-match tiebreak: DR first, then earliest declared, then disaster number.
--
-- mart:
-- * mv_outside_state_period    state x loss period (+ 'ALL' rollups), loss years 1986+. Upper
--                              share = (outside_state_declared + outside_undeclared) /
--                              (matched + both) = the original headline
--                              (analytics/headline/01_outside_declared_by_state_period.sql);
--                              lower share = outside_undeclared / same denominator.
-- * mv_county_year_flood       county x year, all years (is_reliable_period = year >= 1986);
--                              statewide/unknown locations (county '000') excluded.
-- * mv_disaster_county_claims  disaster x county, matched claims only.
-- * mv_undeclared_flood_events county x loss date with >= 10 outside claims (both outside
--                              statuses, match_status column), the state declaration for
--                              outside_state_declared, and the nearest flood-relevant declaration
--                              designating the county (gap logic as in
--                              analytics/headline/02_near_miss_sensitivity.sql).
--                              Website default: match_status = 'outside_undeclared' AND
--                              is_reliable_period.
-- * v_disaster_claims          gains is_flood_relevant, flood_relevance_reason,
--                              incident_begin_date, incident_end_date (appended).
-- * v_data_freshness           last successful ingest / transform and record counts. It reads
--                              meta and staging with dw_owner's rights, so analyst_ro (no access
--                              to meta/staging) sees only these aggregates.
-- * v_county_year_summary      DROPPED: superseded by mv_county_year_flood; nothing consumes it.
--
-- Refresh: the transform's last step refreshes every MV in mart (CONCURRENTLY where it has a
-- unique index; all four do) as etl_writer, which gets MAINTAIN (PG 17) on each MV and USAGE on
-- mart, and nothing else there. The MVs stay owned by dw_owner.
-- Deploy order: apply this BEFORE deploying the 04_fct_nfip_claim.sql that writes match_status
-- (the old transform does not set it and would fail the NOT NULL). Then dw-etl transform --force:
-- it should change no fct row (the backfill uses the same rule) and refreshes the MVs.

SET ROLE dw_owner;

-- ---------------------------------------------------------------------------
-- core.fct_nfip_claim.match_status / state_disaster_key
ALTER TABLE core.fct_nfip_claim
    ADD COLUMN match_status       text,
    ADD COLUMN state_disaster_key integer
        CONSTRAINT fk_fnc_state_disaster REFERENCES core.dim_disaster (disaster_key);

WITH c AS (
    SELECT f.claim_key, f.disaster_key, l.county_fips, l.state_code, dt.full_date AS loss_date
      FROM core.fct_nfip_claim f
      JOIN core.dim_location l ON l.location_key = f.location_key
      LEFT JOIN core.dim_date dt ON dt.date_key = f.loss_date_key
), sm AS (
    SELECT DISTINCT ON (o.state_code, o.loss_date) o.state_code, o.loss_date, d.disaster_key
      FROM (SELECT DISTINCT state_code, loss_date FROM c
             WHERE disaster_key IS NULL AND county_fips <> '000') o
      JOIN core.dim_disaster d
        ON d.is_flood_relevant
       AND d.state_code = o.state_code
       AND o.loss_date BETWEEN d.incident_begin_date
                           AND coalesce(d.incident_end_date, d.incident_begin_date + 30)
     ORDER BY o.state_code, o.loss_date, (d.declaration_type = 'DR') DESC, d.declaration_date,
              d.disaster_number
)
UPDATE core.fct_nfip_claim f
   SET match_status = CASE WHEN c.disaster_key IS NOT NULL THEN 'matched'
                           WHEN c.county_fips = '000'      THEN 'no_county'
                           WHEN sm.disaster_key IS NOT NULL THEN 'outside_state_declared'
                           ELSE 'outside_undeclared' END,
       state_disaster_key = CASE WHEN c.disaster_key IS NULL AND c.county_fips <> '000'
                                 THEN sm.disaster_key END
  FROM c
  LEFT JOIN sm ON sm.state_code = c.state_code AND sm.loss_date = c.loss_date
 WHERE f.claim_key = c.claim_key;

ALTER TABLE core.fct_nfip_claim
    ALTER COLUMN match_status SET NOT NULL,
    ADD CONSTRAINT ck_fnc_match_status
        CHECK (match_status IN ('matched', 'outside_state_declared', 'outside_undeclared',
                                'no_county')),
    ADD CONSTRAINT ck_fnc_matched_has_disaster
        CHECK ((match_status = 'matched') = (disaster_key IS NOT NULL)),
    ADD CONSTRAINT ck_fnc_state_disaster_only_state_declared
        CHECK ((match_status = 'outside_state_declared') = (state_disaster_key IS NOT NULL));
CREATE INDEX ix_fnc_state_disaster ON core.fct_nfip_claim (state_disaster_key);

-- ---------------------------------------------------------------------------
DROP VIEW mart.v_county_year_summary;

-- ---------------------------------------------------------------------------
CREATE MATERIALIZED VIEW mart.mv_outside_state_period AS
WITH c AS (
    SELECT coalesce(l.state_code, 'UN') AS state_code,
           CASE WHEN dt.year BETWEEN 1986 AND 1989 THEN '1986-89'
                WHEN dt.year >= 2020              THEN '2020-26'
                ELSE (dt.year / 10 * 10)::text || 's' END AS period,
           f.match_status AS s,
           f.total_paid   AS paid
      FROM core.fct_nfip_claim f
      JOIN core.dim_location l ON l.location_key = f.location_key
      JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key
     WHERE dt.year >= 1986
), g AS (
    SELECT coalesce(state_code, 'ALL') AS state,
           coalesce(period, 'ALL')     AS period,
           count(*)                                               AS claims,
           count(*) FILTER (WHERE s = 'matched')                  AS matched,
           count(*) FILTER (WHERE s = 'outside_state_declared')   AS outside_state_declared,
           count(*) FILTER (WHERE s = 'outside_undeclared')       AS outside_undeclared,
           count(*) FILTER (WHERE s = 'no_county')                AS no_county,
           sum(paid)                                                           AS paid_total,
           coalesce(sum(paid) FILTER (WHERE s = 'matched'), 0)                 AS paid_matched,
           coalesce(sum(paid) FILTER (WHERE s = 'outside_state_declared'), 0)  AS paid_outside_state_declared,
           coalesce(sum(paid) FILTER (WHERE s = 'outside_undeclared'), 0)      AS paid_outside_undeclared,
           coalesce(sum(paid) FILTER (WHERE s = 'no_county'), 0)               AS paid_no_county
      FROM c
     GROUP BY GROUPING SETS ((state_code, period), (state_code), (period), ())
)
SELECT state, period, claims, matched, outside_state_declared, outside_undeclared, no_county,
       round(100.0 * (outside_state_declared + outside_undeclared)
             / nullif(claims - no_county, 0), 1)                                AS pct_outside_upper_claims,
       round(100.0 * outside_undeclared / nullif(claims - no_county, 0), 1)     AS pct_outside_lower_claims,
       round(100.0 * (paid_outside_state_declared + paid_outside_undeclared)
             / nullif(paid_total - paid_no_county, 0), 1)                       AS pct_outside_upper_paid,
       round(100.0 * paid_outside_undeclared
             / nullif(paid_total - paid_no_county, 0), 1)                       AS pct_outside_lower_paid,
       round(100.0 * no_county / nullif(claims, 0), 1)                          AS pct_no_county,
       claims < 100                                                             AS is_small_cell,
       paid_total, paid_matched, paid_outside_state_declared, paid_outside_undeclared,
       paid_no_county,
       round(paid_matched / nullif(matched, 0), 0)                              AS avg_paid_matched,
       round(paid_outside_state_declared / nullif(outside_state_declared, 0), 0)
                                                                                AS avg_paid_outside_state_declared,
       round(paid_outside_undeclared / nullif(outside_undeclared, 0), 0)        AS avg_paid_outside_undeclared
  FROM g;

CREATE UNIQUE INDEX ux_mv_outside_state_period ON mart.mv_outside_state_period (state, period);

-- ---------------------------------------------------------------------------
-- Claims by loss year; flood_declarations by the county's declaration year (fct_disaster_area).
CREATE MATERIALIZED VIEW mart.mv_county_year_flood AS
WITH c AS (
    SELECT f.location_key, dt.year,
           count(*)                                                       AS claims,
           count(*) FILTER (WHERE f.match_status = 'matched')             AS matched,
           count(*) FILTER (WHERE f.match_status = 'outside_state_declared') AS outside_state_declared,
           count(*) FILTER (WHERE f.match_status = 'outside_undeclared')  AS outside_undeclared,
           sum(f.total_paid)                                              AS paid_total,
           sum(f.total_paid) FILTER (WHERE f.match_status = 'matched')    AS paid_matched,
           sum(f.total_paid) FILTER (WHERE f.match_status = 'outside_state_declared')
                                                                          AS paid_outside_state_declared,
           sum(f.total_paid) FILTER (WHERE f.match_status = 'outside_undeclared')
                                                                          AS paid_outside_undeclared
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
       year >= 1986                                  AS is_reliable_period,
       coalesce(c.claims, 0)                         AS claims,
       coalesce(c.matched, 0)                        AS matched,
       coalesce(c.outside_state_declared, 0)         AS outside_state_declared,
       coalesce(c.outside_undeclared, 0)             AS outside_undeclared,
       coalesce(c.paid_total, 0)                     AS paid_total,
       coalesce(c.paid_matched, 0)                   AS paid_matched,
       coalesce(c.paid_outside_state_declared, 0)    AS paid_outside_state_declared,
       coalesce(c.paid_outside_undeclared, 0)        AS paid_outside_undeclared,
       coalesce(d.flood_declarations, 0)             AS flood_declarations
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
-- Both outside statuses; one status per (county, loss date) since the county match depends on
-- (county, date) and the state check on (state, date). Website default:
-- match_status = 'outside_undeclared' AND is_reliable_period.
-- state_*: the state declaration active on the loss date (outside_state_declared only).
-- nearest_*: smallest gap in days to a flood-relevant window (begin .. coalesce(end, begin + 30))
-- designated for the county, before or after; ties: DR, then earliest declared, then number.
-- NULL when no flood-relevant declaration ever designated the county.
CREATE MATERIALIZED VIEW mart.mv_undeclared_flood_events AS
WITH ev AS (
    SELECT f.location_key, dt.full_date AS loss_date, dt.year, f.match_status,
           f.state_disaster_key, count(*) AS claims, sum(f.total_paid) AS paid
      FROM core.fct_nfip_claim f
      JOIN core.dim_date dt ON dt.date_key = f.loss_date_key
     WHERE f.match_status IN ('outside_state_declared', 'outside_undeclared')
     GROUP BY 1, 2, 3, 4, 5
    HAVING count(*) >= 10
)
SELECT l.fips5, l.state_code, l.county_name, ev.loss_date,
       ev.year                         AS loss_year,
       ev.year >= 1986                 AS is_reliable_period,
       ev.match_status,
       ev.claims, ev.paid,
       round(ev.paid / ev.claims, 2)   AS avg_paid,
       sd.disaster_number              AS state_disaster_number,
       sd.title                        AS state_disaster_title,
       n.disaster_number               AS nearest_disaster_number,
       n.title                         AS nearest_title,
       n.gap_days
  FROM ev
  JOIN core.dim_location l ON l.location_key = ev.location_key
  LEFT JOIN core.dim_disaster sd ON sd.disaster_key = ev.state_disaster_key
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
CREATE INDEX ix_mv_undeclared_flood_events_state_decl
    ON mart.mv_undeclared_flood_events (state_disaster_number);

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
