-- 08_incident_date_reliability.sql
-- Purpose: find the year FEMA stopped recording incident_begin_date = declaration_date (a window
--          that sits on the declaration day and cannot catch the flood). For each year 1970-2000,
--          flood-relevant DR/EM only (final rule, computed inline so it runs before or after V005):
--          declarations by declaration year, % with begin = declaration date, median
--          (declaration_date - incident_begin_date) and median window length in days; and the claim
--          match rate under the rule by loss year (% of all claims and of county claims).
-- Date:    2026-11-30 (Phase 2 flood-relevant matching fix; read-only, run as analyst_ro)
-- Run with: SET work_mem = '256MB';
WITH fr AS (
  SELECT d.disaster_key, d.declaration_date, d.incident_begin_date,
         coalesce(d.incident_end_date, d.incident_begin_date + 30) AS window_end
  FROM core.dim_disaster d
  WHERE d.declaration_type IN ('DR','EM')
    AND (d.incident_type IN ('Flood','Hurricane','Severe Storm','Coastal Storm','Tropical Storm',
                             'Tropical Depression','Typhoon','Dam/Levee Break','Mud/Landslide',
                             'Tsunami')
         OR d.title ~* '\m(flood(s|ing)?|mudslides?|mudflows?|debris flows?|landslides?|storm surge|levees?|dam (break|failure)|tsunami|tidal|seismic (sea )?waves?|ice jams?|snow ?melt|coastal storms?|typhoons?|hurricanes?|tropical storms?)\M')
),
decl AS (
  SELECT extract(year FROM declaration_date)::int AS yr,
         count(*) AS decls,
         round(100.0*count(*) FILTER (WHERE incident_begin_date = declaration_date)/count(*), 1)
           AS pct_begin_eq_decl,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY declaration_date - incident_begin_date)
           AS median_lag_days,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY window_end - incident_begin_date)
           AS median_window_days
  FROM fr GROUP BY 1
),
claims AS (
  SELECT f.claim_key, f.location_key, dt.full_date AS loss_date, dt.year AS yr,
         l.county_fips <> '000' AS has_county
  FROM core.fct_nfip_claim f
  JOIN core.dim_location l ON l.location_key = f.location_key
  JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key
  WHERE dt.year BETWEEN 1970 AND 2000
),
m AS (
  SELECT DISTINCT c.claim_key
  FROM claims c
  JOIN core.fct_disaster_area a ON a.location_key = c.location_key
  JOIN fr ON fr.disaster_key = a.disaster_key
  WHERE c.has_county AND c.loss_date BETWEEN fr.incident_begin_date AND fr.window_end
),
cl AS (
  SELECT c.yr, count(*) AS claims, count(*) FILTER (WHERE c.has_county) AS county_claims,
         count(m.claim_key) AS matched
  FROM claims c LEFT JOIN m USING (claim_key)
  GROUP BY 1
)
SELECT y AS year, decl.decls, decl.pct_begin_eq_decl, decl.median_lag_days,
       decl.median_window_days,
       cl.claims AS loss_year_claims, cl.matched,
       round(100.0*cl.matched/nullif(cl.claims,0), 1)        AS pct_matched,
       round(100.0*cl.matched/nullif(cl.county_claims,0), 1) AS pct_matched_county
FROM generate_series(1970, 2000) AS y
LEFT JOIN decl ON decl.yr = y
LEFT JOIN cl   ON cl.yr = y
ORDER BY y;
