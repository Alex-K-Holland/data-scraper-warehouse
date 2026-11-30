-- 04_designation_coverage_gaps.sql
-- Purpose: find counties whose FEMA designated-area records look incomplete: counties with
--          >= 1,000 NFIP claims (all loss years) and a span of 10+ years, within the NFIP claims
--          era (from 1978-01-01, the first claim year, to today), with NO designation record of
--          any declaration type (DR/EM/FM, any incident) in fct_disaster_area. Orleans Parish
--          before 1998-09 is the known case. Report only: the website flags these
--          (in_designation_gap) but nothing fills them.
--          A long gap is not proof of missing data (a county can go a decade without a declared
--          disaster); the claims and outside_state_declared counts inside the gap show where it
--          matters (outside_state_declared: a flood declaration was active elsewhere in the state).
-- Definition: mart.v_designation_gaps (V007) -- the single definition, also used by the
--          in_designation_gap flags of mv_county_year_flood and mv_undeclared_flood_events.
--          gap_start/gap_end = consecutive designation dates, or the 1978-01-01 / today bounds
--          (open_ended = no designation since gap_start); claims_in_gap etc. count claims with a
--          loss date strictly inside the gap.
-- Needs:   V006 (fct_nfip_claim.match_status), V007 (mart.v_designation_gaps).
-- Date:    2026-11-30 (read-only, run as analyst_ro).
SELECT g.fips5, g.state_code, g.county_name, g.claims_all_years,
       g.gap_start, g.gap_end, g.open_ended, g.gap_years,
       (SELECT min(dt.full_date) FROM core.fct_disaster_area a
          JOIN core.dim_date dt ON dt.date_key = a.declaration_date_key
         WHERE a.location_key = l.location_key) AS first_designation,
       count(f.claim_key)                                                          AS claims_in_gap,
       count(f.claim_key) FILTER (WHERE f.match_status = 'outside_state_declared') AS state_declared_in_gap,
       count(f.claim_key) FILTER (WHERE f.match_status = 'outside_undeclared')     AS undeclared_in_gap,
       round(coalesce(sum(f.total_paid), 0) / 1e6, 1)                              AS paid_in_gap_musd
FROM mart.v_designation_gaps g
JOIN core.dim_location l ON l.fips5 = g.fips5
LEFT JOIN core.dim_date dt ON dt.full_date > g.gap_start AND dt.full_date < g.gap_end
LEFT JOIN core.fct_nfip_claim f ON f.location_key = l.location_key AND f.loss_date_key = dt.date_key
GROUP BY g.fips5, g.state_code, g.county_name, g.claims_all_years, l.location_key,
         g.gap_start, g.gap_end, g.open_ended, g.gap_years
ORDER BY state_declared_in_gap DESC, claims_in_gap DESC;
