-- V008__designation_gap_flags_perf.sql
-- Performance fix for V007's in_designation_gap flags. V007 looked the flags up with a correlated
-- EXISTS on mart.v_designation_gaps, which Postgres evaluated per row (the view aggregates
-- fct_nfip_claim, ~1 s per call): refreshes went from 4.3 s to 401 s (mv_county_year_flood) and
-- 2.4 s to 67 s (mv_undeclared_flood_events). Both MVs now read the view ONCE
-- (WITH g AS MATERIALIZED) and LEFT JOIN on it; the gap definition stays in the view. Same
-- columns, same order, same contents; indexes, grants and MAINTAIN recreated.
-- county x year: in_designation_gap = any day of the year inside a gap (via the (fips5, year)
--   set gy, DISTINCT because a year can touch two consecutive gaps).
-- event: in_designation_gap = gap_start < loss_date < gap_end.
-- Run as dw_migrator, same psql invocation as V001 (single transaction, -1).

SET ROLE dw_owner;

DROP MATERIALIZED VIEW mart.mv_county_year_flood;
DROP MATERIALIZED VIEW mart.mv_undeclared_flood_events;

CREATE MATERIALIZED VIEW mart.mv_county_year_flood AS
WITH g AS MATERIALIZED (SELECT * FROM mart.v_designation_gaps),
gy AS (     -- (county, year) with any day of the year inside a gap of the county
    SELECT DISTINCT g.fips5, y::smallint AS gap_year
      FROM g
     CROSS JOIN generate_series(extract(year FROM g.gap_start)::int,
                                extract(year FROM g.gap_end)::int) AS y
     WHERE g.gap_start < make_date(y, 12, 31) AND g.gap_end > make_date(y, 1, 1)
), c AS (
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
       gy.fips5 IS NOT NULL                          AS in_designation_gap,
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
  LEFT JOIN gy ON gy.fips5 = l.fips5 AND gy.gap_year = year
 WHERE l.county_fips <> '000';

CREATE UNIQUE INDEX ux_mv_county_year_flood ON mart.mv_county_year_flood (fips5, year);
CREATE INDEX ix_mv_county_year_flood_state ON mart.mv_county_year_flood (state_code, year);
CREATE INDEX ix_mv_county_year_flood_year  ON mart.mv_county_year_flood (year);

CREATE MATERIALIZED VIEW mart.mv_undeclared_flood_events AS
WITH g AS MATERIALIZED (SELECT * FROM mart.v_designation_gaps),
ev AS (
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
       g.fips5 IS NOT NULL             AS in_designation_gap,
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
  -- A county's gaps are consecutive open intervals, so a date lies in at most one: no fan-out.
  LEFT JOIN g ON g.fips5 = l.fips5 AND g.gap_start < ev.loss_date AND g.gap_end > ev.loss_date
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
GRANT SELECT ON mart.mv_county_year_flood, mart.mv_undeclared_flood_events TO analyst_ro;
GRANT MAINTAIN ON mart.mv_county_year_flood, mart.mv_undeclared_flood_events TO etl_writer;

INSERT INTO meta.schema_migrations (version) VALUES ('V008');
