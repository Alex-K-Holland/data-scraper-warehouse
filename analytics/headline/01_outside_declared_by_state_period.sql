-- 01_outside_declared_by_state_period.sql
-- Purpose: Phase 2 headline. Share of NFIP claims (and dollars) with a county that fall OUTSIDE
--          any declared flood disaster, by state x period, with state, period and national totals
--          (GROUPING SETS; 'ALL' marks a rolled-up dimension).
-- Definitions:
--   * matched   = fct_nfip_claim.disaster_key IS NOT NULL. Since V005 (2026-11-30) this means a
--                 flood-relevant DR/EM declaration (incident type flagged in core.ref_incident_type,
--                 or a flood term in the title) covering the claim's county, loss date inclusive
--                 between incident begin and coalesce(end, begin + 30). FM never matches.
--   * outside   = not matched, and the claim has a county (dim_location.county_fips <> '000').
--   * no_county = statewide location (county '000') or the Unknown member 00000 (state 'UN'):
--                 cannot be matched, so excluded from the headline share and reported separately
--                 (pct_no_county = share of all claims in the cell).
--   * headline share = outside / (matched + outside), for claims and for total_paid
--                 (building + contents + ICC, gross, nominal dollars).
--   * period by loss date: 1986-89, then one per decade (1990s, 2000s, 2010s, 2020s, ...); the
--                 latest is open (to date). Until 2026-12-06 (V009) 2020+ was labelled '2020-26'.
-- Cutoff (loss year >= 1986): before ~1986 FEMA recorded incident_begin_date = declaration_date
--   with a zero-day window for most flood declarations (86-100% through 1982, 26-45% in 1983-85,
--   0% from 1986), so those windows cannot contain the flood and early "outside" shares would be a
--   recording artifact. See analytics/diagnostics/08_incident_date_reliability.sql.
--   Pre-1986 claims are excluded here and reported in the methodology note.
-- Date:    2026-11-30 (read-only, run as analyst_ro)
WITH c AS (
  SELECT coalesce(l.state_code, 'UN') AS state_code,
         CASE WHEN dt.year BETWEEN 1986 AND 1989 THEN '1986-89'
              ELSE (dt.year/10*10)::text || 's' END AS period,
         CASE WHEN f.disaster_key IS NOT NULL THEN 'matched'      -- only flood-relevant DR/EM since V005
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
             / nullif(count(*) FILTER (WHERE bucket <> 'no_county'), 0), 1)            AS pct_outside_claims,
       round(100.0 * sum(total_paid) FILTER (WHERE bucket = 'outside')
             / nullif(sum(total_paid) FILTER (WHERE bucket <> 'no_county'), 0), 1)     AS pct_outside_paid,
       round(sum(total_paid) FILTER (WHERE bucket = 'outside') / 1e6, 1)               AS outside_paid_musd,
       round(avg(total_paid) FILTER (WHERE bucket = 'matched'), 0)                     AS avg_paid_matched,
       round(avg(total_paid) FILTER (WHERE bucket = 'outside'), 0)                     AS avg_paid_outside,
       round(100.0 * count(*) FILTER (WHERE bucket = 'no_county') / count(*), 1)       AS pct_no_county
FROM c
GROUP BY GROUPING SETS ((state_code, period), (state_code), (period), ())
ORDER BY state_code NULLS FIRST, period NULLS LAST;
