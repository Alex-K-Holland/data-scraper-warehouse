-- V007__evacuation_exclusion_designation_gaps.sql
-- 1. Flood-relevance EXCLUSION by title. Host-state evacuation declarations (41 Katrina EMs,
--    e.g. EM-3262 "HURRICANE KATRINA EVACUATION", NY) carry the storm's incident type, so V005
--    made them flood-relevant and they matched claims in states the storm never reached. A DR/EM
--    whose title matches \mevacuat (case-insensitive) is now NOT flood-relevant, overriding both
--    the incident-type and the title inclusion; 02_dim_disaster records it as
--    flood_relevance_reason = 'excluded_title' (only when it would otherwise have qualified).
--    Pre-landfall hurricane EMs without an in-state DR are deliberately kept (decided 2026-11-30).
--    This migration only widens the constraints; the transform re-flags the declarations and
--    re-matches the claims (dw-etl transform --force after deploying the matching 02).
-- 2. Designation gaps: mart.v_designation_gaps holds THE definition (previously only in
--    analytics/headline/04_designation_coverage_gaps.sql, which now reads the view): counties
--    (county_fips <> '000') with >= 1,000 NFIP claims (all loss years) and a span of >= 10 years
--    (3,653 days) within 1978-01-01 .. today with no designation record of any declaration type in
--    fct_disaster_area. A date is in a gap if gap_start < date < gap_end (both bounds excluded:
--    they are designation dates or the 1978-01-01 / today bounds).
--    mv_county_year_flood and mv_undeclared_flood_events are recreated with in_designation_gap:
--      county x year: any day of the year inside a gap of that county;
--      event:         the loss date inside a gap of that county.
-- Run as dw_migrator, same psql invocation as V001 (single transaction, -1).

SET ROLE dw_owner;

-- ---------------------------------------------------------------------------
-- 1. dim_disaster: allow 'excluded_title'. is_flood_relevant is true exactly for the two
-- inclusion reasons (coalesce: a NULL reason must give false, not NULL, or the CHECK would pass).
ALTER TABLE core.dim_disaster
    DROP CONSTRAINT ck_dim_disaster_flood_reason,
    DROP CONSTRAINT ck_dim_disaster_flood_reason_set,
    ADD CONSTRAINT ck_dim_disaster_flood_reason
        CHECK (flood_relevance_reason IN ('incident_type', 'title', 'excluded_title')),
    ADD CONSTRAINT ck_dim_disaster_flood_reason_set
        CHECK (is_flood_relevant
               = coalesce(flood_relevance_reason IN ('incident_type', 'title'), false));

-- ---------------------------------------------------------------------------
-- 2. Designation gaps.
CREATE VIEW mart.v_designation_gaps AS
WITH cty AS (
    SELECT f.location_key, count(*) AS claims
      FROM core.fct_nfip_claim f
      JOIN core.dim_location l ON l.location_key = f.location_key
     WHERE l.county_fips <> '000'
     GROUP BY 1
    HAVING count(*) >= 1000
), bounds AS (
    SELECT DISTINCT a.location_key, dt.full_date AS d
      FROM core.fct_disaster_area a
      JOIN core.dim_date dt ON dt.date_key = a.declaration_date_key
     WHERE a.location_key IN (SELECT location_key FROM cty)
    UNION SELECT location_key, date '1978-01-01' FROM cty
    UNION SELECT location_key, current_date FROM cty
), gaps AS (
    SELECT location_key, d AS gap_start,
           lead(d) OVER (PARTITION BY location_key ORDER BY d) AS gap_end
      FROM bounds
)
SELECT l.fips5, l.state_code, l.county_name, cty.claims AS claims_all_years,
       g.gap_start, g.gap_end,
       g.gap_end = current_date                         AS open_ended,
       round((g.gap_end - g.gap_start) / 365.25, 1)     AS gap_years
  FROM gaps g
  JOIN cty ON cty.location_key = g.location_key
  JOIN core.dim_location l ON l.location_key = g.location_key
 WHERE g.gap_end IS NOT NULL
   AND g.gap_end - g.gap_start >= 3653;

-- Recreated with in_designation_gap (an MV cannot gain a column). Same definitions as V006.
DROP MATERIALIZED VIEW mart.mv_county_year_flood;
DROP MATERIALIZED VIEW mart.mv_undeclared_flood_events;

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
       EXISTS (SELECT 1 FROM mart.v_designation_gaps g
                WHERE g.fips5 = l.fips5
                  AND g.gap_start < make_date(year, 12, 31)
                  AND g.gap_end   > make_date(year, 1, 1)) AS in_designation_gap,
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
       EXISTS (SELECT 1 FROM mart.v_designation_gaps g
                WHERE g.fips5 = l.fips5
                  AND g.gap_start < ev.loss_date AND g.gap_end > ev.loss_date)
                                       AS in_designation_gap,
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
-- Grants (the recreated MVs lost theirs).
GRANT SELECT ON ALL TABLES IN SCHEMA mart TO analyst_ro;
GRANT MAINTAIN ON mart.mv_county_year_flood, mart.mv_undeclared_flood_events TO etl_writer;

INSERT INTO meta.schema_migrations (version) VALUES ('V007');
