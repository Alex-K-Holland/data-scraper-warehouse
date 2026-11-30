-- 03_match_rate_by_rule.sql
-- Purpose: match rate by loss period under each candidate rule, re-matched from
--          fct_disaster_area (not by filtering the stored disaster_key, since the DR/earliest
--          tiebreak lets e.g. COVID DRs displace real flood DRs):
--          current stored match / re-match all types / excluding Biological / water-only DR+EM.
-- Date:    2026-11-30 (Phase 2 match-quality audit; read-only, run as analyst_ro)
-- Run with: SET work_mem = '256MB';
WITH claims AS (
  SELECT f.claim_key, f.location_key, f.disaster_key, f.total_paid,
         dt.full_date AS loss_date,
         l.county_fips <> '000' AS has_county,
         CASE WHEN dt.year IS NULL                THEN 'no loss date'
              WHEN dt.year BETWEEN 2020 AND 2023  THEN dt.year::text
              WHEN dt.year >= 2024                THEN '2024-26'
              ELSE (dt.year/10*10)::text || 's' END AS period
  FROM core.fct_nfip_claim f
  JOIN core.dim_location l ON l.location_key = f.location_key
  LEFT JOIN core.dim_date dt ON dt.date_key = f.loss_date_key
),
cand AS (
  SELECT c.claim_key,
         bool_or(d.incident_type <> 'Biological') AS m_nobio,
         bool_or(d.declaration_type IN ('DR','EM')
                 AND d.incident_type IN ('Flood','Hurricane','Severe Storm','Coastal Storm',
                                         'Tropical Storm','Typhoon','Dam/Levee Break',
                                         'Mud/Landslide','Tsunami')) AS m_water
  FROM claims c
  JOIN core.fct_disaster_area a ON a.location_key = c.location_key
  JOIN core.dim_disaster d      ON d.disaster_key = a.disaster_key
  WHERE c.has_county
    AND c.loss_date BETWEEN d.incident_begin_date
                        AND COALESCE(d.incident_end_date, d.incident_begin_date + 30)
  GROUP BY c.claim_key
)
SELECT c.period,
       count(*)                                    AS claims,
       count(*) FILTER (WHERE c.has_county)        AS county_claims,
       count(c.disaster_key)                       AS matched_current,
       count(m.claim_key)                          AS matched_rematch_all,
       count(*) FILTER (WHERE m.m_nobio)           AS matched_excl_bio,
       count(*) FILTER (WHERE m.m_water)           AS matched_water_dr_em,
       round(100.0*count(c.disaster_key)/count(*), 1)                 AS pct_current,
       round(100.0*count(*) FILTER (WHERE m.m_nobio)/count(*), 1)     AS pct_excl_bio,
       round(100.0*count(*) FILTER (WHERE m.m_water)/count(*), 1)     AS pct_water,
       round(100.0*sum(c.total_paid) FILTER (WHERE c.disaster_key IS NOT NULL)
             / nullif(sum(c.total_paid),0), 1)                        AS pct_paid_current,
       round(100.0*sum(c.total_paid) FILTER (WHERE m.m_water)
             / nullif(sum(c.total_paid),0), 1)                        AS pct_paid_water
FROM claims c
LEFT JOIN cand m USING (claim_key)
GROUP BY ROLLUP (c.period)
ORDER BY c.period NULLS LAST;
