-- 06_flood_rule_comparison.sql
-- Purpose: dry run of the flood-relevant rule. Match rate by loss period (same periods as
--          03_match_rate_by_rule.sql), re-matched from fct_disaster_area: current stored match
--          vs. DR/EM type list only vs. DR/EM type list + title rule. Claim % and $ % are of
--          all claims in the period.
-- Date:    2026-11-30 (Phase 2 flood-relevant matching fix; read-only, run as analyst_ro)
--          Regex extended 2026-11-30: levees?, seismic (sea )?waves?, ice jams?, snow ?melt,
--          coastal storms?, typhoons?, hurricanes?, tropical storms?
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
fr AS (
  SELECT d.disaster_key, d.incident_begin_date, d.incident_end_date,
         d.incident_type IN ('Flood','Hurricane','Severe Storm','Coastal Storm','Tropical Storm',
                             'Tropical Depression','Typhoon','Dam/Levee Break','Mud/Landslide',
                             'Tsunami') AS by_type
  FROM core.dim_disaster d
  WHERE d.declaration_type IN ('DR','EM')
    AND (d.incident_type IN ('Flood','Hurricane','Severe Storm','Coastal Storm','Tropical Storm',
                             'Tropical Depression','Typhoon','Dam/Levee Break','Mud/Landslide',
                             'Tsunami')
         OR d.title ~* '\m(flood(s|ing)?|mudslides?|mudflows?|debris flows?|landslides?|storm surge|levees?|dam (break|failure)|tsunami|tidal|seismic (sea )?waves?|ice jams?|snow ?melt|coastal storms?|typhoons?|hurricanes?|tropical storms?)\M')
),
cand AS (
  SELECT c.claim_key, bool_or(fr.by_type) AS m_type
  FROM claims c
  JOIN core.fct_disaster_area a ON a.location_key = c.location_key
  JOIN fr ON fr.disaster_key = a.disaster_key
  WHERE c.has_county
    AND c.loss_date BETWEEN fr.incident_begin_date
                        AND coalesce(fr.incident_end_date, fr.incident_begin_date + 30)
  GROUP BY c.claim_key
)
SELECT c.period,
       count(*)                                   AS claims,
       count(c.disaster_key)                      AS m_current,
       count(*) FILTER (WHERE m.m_type)           AS m_type,
       count(m.claim_key)                         AS m_type_title,
       round(100.0*count(c.disaster_key)/count(*), 1)            AS pct_current,
       round(100.0*count(*) FILTER (WHERE m.m_type)/count(*), 1) AS pct_type,
       round(100.0*count(m.claim_key)/count(*), 1)               AS pct_type_title,
       round(100.0*sum(c.total_paid) FILTER (WHERE c.disaster_key IS NOT NULL)
             / nullif(sum(c.total_paid),0), 1)                   AS pct_paid_current,
       round(100.0*sum(c.total_paid) FILTER (WHERE m.m_type)
             / nullif(sum(c.total_paid),0), 1)                   AS pct_paid_type,
       round(100.0*sum(c.total_paid) FILTER (WHERE m.claim_key IS NOT NULL)
             / nullif(sum(c.total_paid),0), 1)                   AS pct_paid_type_title
FROM claims c
LEFT JOIN cand m USING (claim_key)
GROUP BY ROLLUP (c.period)
ORDER BY c.period NULLS LAST;
