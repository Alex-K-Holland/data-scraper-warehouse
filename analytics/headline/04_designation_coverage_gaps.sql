-- 04_designation_coverage_gaps.sql
-- Purpose: find counties whose FEMA designated-area records look incomplete: counties with
--          >= 1,000 NFIP claims (all loss years) and a span of 10+ years, within the NFIP claims
--          era (from 1978-01-01, the first claim year, to today), with NO designation record of
--          any declaration type (DR/EM/FM, any incident) in fct_disaster_area. Orleans Parish
--          before 1998-09 is the known case. Report only: nothing in the pipeline adjusts for it.
--          A long gap is not proof of missing data (a county can go a decade without a declared
--          disaster); the claims and outside_state_declared counts inside the gap show where it
--          matters (outside_state_declared: a flood declaration was active elsewhere in the state).
-- Columns: gap_start/gap_end = consecutive designation dates, or the 1978-01-01 / today bounds
--          (open_ended = no designation since gap_start); claims_in_gap etc. count claims with a
--          loss date strictly inside the gap.
-- Needs:   V006 (fct_nfip_claim.match_status).
-- Date:    2026-11-30 (read-only, run as analyst_ro).
WITH cty AS (
  SELECT f.location_key, count(*) AS claims
  FROM core.fct_nfip_claim f
  JOIN core.dim_location l ON l.location_key = f.location_key
  WHERE l.county_fips <> '000'
  GROUP BY 1
  HAVING count(*) >= 1000
),
bounds AS (
  SELECT DISTINCT a.location_key, dt.full_date AS d
  FROM core.fct_disaster_area a
  JOIN core.dim_date dt ON dt.date_key = a.declaration_date_key
  WHERE a.location_key IN (SELECT location_key FROM cty)
  UNION SELECT location_key, date '1978-01-01' FROM cty
  UNION SELECT location_key, current_date FROM cty
),
gaps AS (
  SELECT location_key, d AS gap_start,
         lead(d) OVER (PARTITION BY location_key ORDER BY d) AS gap_end
  FROM bounds
)
SELECT l.fips5, l.state_code, l.county_name, cty.claims AS claims_all_years,
       g.gap_start, g.gap_end, g.gap_end = current_date AS open_ended,
       round((g.gap_end - g.gap_start) / 365.25, 1) AS gap_years,
       (SELECT min(dt.full_date) FROM core.fct_disaster_area a
          JOIN core.dim_date dt ON dt.date_key = a.declaration_date_key
         WHERE a.location_key = g.location_key) AS first_designation,
       count(f.claim_key)                                                     AS claims_in_gap,
       count(f.claim_key) FILTER (WHERE f.match_status = 'outside_state_declared') AS state_declared_in_gap,
       count(f.claim_key) FILTER (WHERE f.match_status = 'outside_undeclared')     AS undeclared_in_gap,
       round(coalesce(sum(f.total_paid), 0) / 1e6, 1)                         AS paid_in_gap_musd
FROM gaps g
JOIN cty ON cty.location_key = g.location_key
JOIN core.dim_location l ON l.location_key = g.location_key
LEFT JOIN core.dim_date dt ON dt.full_date > g.gap_start AND dt.full_date < g.gap_end
LEFT JOIN core.fct_nfip_claim f ON f.location_key = g.location_key AND f.loss_date_key = dt.date_key
WHERE g.gap_end IS NOT NULL
  AND g.gap_end - g.gap_start >= 3653          -- 10 years
GROUP BY l.fips5, l.state_code, l.county_name, cty.claims, g.location_key, g.gap_start, g.gap_end
ORDER BY state_declared_in_gap DESC, claims_in_gap DESC;
