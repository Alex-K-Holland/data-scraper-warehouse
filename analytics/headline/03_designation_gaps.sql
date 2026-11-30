-- 03_designation_gaps.sql
-- Purpose: size the designation-gap problem behind the headline. Of the OUTSIDE claims (loss year
--          >= 1986, has a county, no county match), how many have a loss date inside the window
--          (begin .. coalesce(end, begin + 30), inclusive) of a flood-relevant DR/EM declared in
--          the SAME STATE (any designated area, statewide included), although their own county was
--          not designated? Either the county really was not designated, or FEMA's area list is
--          incomplete (e.g. Orleans Parish has no area rows before 1998-09, so the May 1995 LA
--          flood, DR-1049, misses Orleans). Upper bound on designation gaps.
--          Also the headline as an upper bound (all outside) and a lower bound (outside with no
--          flood declaration active anywhere in the state).
-- Independent of fct_nfip_claim.match_status (V006): computed from disaster_key and dim_disaster,
--          so it cross-checks the 'outside_state_declared' status (1986+ counts must agree).
-- Date:    2026-11-30 (read-only, run as analyst_ro). Run with: SET work_mem = '256MB';
WITH c AS (
  SELECT f.total_paid, l.state_code, dt.full_date, dt.year,
         CASE WHEN f.disaster_key IS NOT NULL THEN 'matched'
              WHEN l.county_fips <> '000'     THEN 'outside'
              ELSE 'no_county' END AS bucket
  FROM core.fct_nfip_claim f
  JOIN core.dim_location l ON l.location_key = f.location_key
  JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key
  WHERE dt.year >= 1986
),
sd AS (   -- (state, date) pairs of outside claims covered by an in-state flood window
  SELECT DISTINCT o.state_code, o.full_date
  FROM (SELECT DISTINCT state_code, full_date FROM c WHERE bucket = 'outside') o
  JOIN core.dim_disaster d
    ON d.is_flood_relevant AND d.state_code = o.state_code
   AND o.full_date BETWEEN d.incident_begin_date
                       AND coalesce(d.incident_end_date, d.incident_begin_date + 30)
),
x AS (
  SELECT c.*,
         CASE WHEN c.bucket <> 'outside'     THEN c.bucket
              WHEN sd.full_date IS NOT NULL THEN 'outside_state_declared'
              ELSE 'outside_undeclared' END AS status,
         CASE WHEN year BETWEEN 1986 AND 1989 THEN '1986-89'
              WHEN year >= 2020              THEN '2020-26'
              ELSE (year/10*10)::text || 's' END AS period
  FROM c LEFT JOIN sd USING (state_code, full_date)
)
SELECT coalesce(period, 'ALL') AS period,
       count(*) FILTER (WHERE bucket = 'outside')                       AS outside,
       count(*) FILTER (WHERE status = 'outside_state_declared')        AS outside_state_declared,
       count(*) FILTER (WHERE status = 'outside_undeclared')            AS outside_undeclared,
       round(100.0 * count(*) FILTER (WHERE status = 'outside_state_declared')
             / count(*) FILTER (WHERE bucket = 'outside'), 1)           AS pct_of_outside_claims,
       round(100.0 * sum(total_paid) FILTER (WHERE status = 'outside_state_declared')
             / sum(total_paid) FILTER (WHERE bucket = 'outside'), 1)    AS pct_of_outside_paid,
       round(100.0 * count(*) FILTER (WHERE bucket = 'outside')
             / count(*) FILTER (WHERE bucket <> 'no_county'), 1)        AS headline_upper_claims,
       round(100.0 * count(*) FILTER (WHERE status = 'outside_undeclared')
             / count(*) FILTER (WHERE bucket <> 'no_county'), 1)        AS headline_lower_claims,
       round(100.0 * sum(total_paid) FILTER (WHERE bucket = 'outside')
             / sum(total_paid) FILTER (WHERE bucket <> 'no_county'), 1) AS headline_upper_paid,
       round(100.0 * sum(total_paid) FILTER (WHERE status = 'outside_undeclared')
             / sum(total_paid) FILTER (WHERE bucket <> 'no_county'), 1) AS headline_lower_paid
FROM x
GROUP BY ROLLUP (period)
ORDER BY period NULLS LAST;
