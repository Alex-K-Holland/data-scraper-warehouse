-- 07_declaration_area_coverage.sql
-- Purpose: are the low 1970s/1980s match rates real or a gap in FEMA's designated-area data?
--          (a) per declaration decade: declarations, how many have >=1 county-level area row,
--              only statewide rows, or no area rows, and avg county area rows per declaration;
--          (b) per claim (loss) decade: share of county claims whose county has ANY declaration
--              (any type) declared in that same decade.
-- Date:    2026-11-30 (Phase 2 flood-relevant matching fix; read-only, run as analyst_ro)
-- (a)
WITH per_decl AS (
  SELECT d.disaster_key, (extract(year FROM d.declaration_date)::int/10*10) AS decade,
         count(a.disaster_area_key) FILTER (WHERE l.county_fips <> '000') AS county_rows,
         count(a.disaster_area_key) FILTER (WHERE l.county_fips =  '000') AS statewide_rows
  FROM core.dim_disaster d
  LEFT JOIN core.fct_disaster_area a ON a.disaster_key = d.disaster_key
  LEFT JOIN core.dim_location l      ON l.location_key = a.location_key
  GROUP BY 1, 2
)
SELECT decade::text || 's' AS decl_decade,
       count(*)                                                       AS declarations,
       count(*) FILTER (WHERE county_rows > 0)                        AS with_county_rows,
       count(*) FILTER (WHERE county_rows = 0 AND statewide_rows > 0) AS statewide_only,
       count(*) FILTER (WHERE county_rows = 0 AND statewide_rows = 0) AS no_area_rows,
       round(avg(county_rows), 1)                                     AS avg_county_rows
FROM per_decl
GROUP BY ROLLUP (decade)
ORDER BY decade NULLS LAST;

-- (b)
WITH decl_county_decade AS (
  SELECT DISTINCT a.location_key, (extract(year FROM d.declaration_date)::int/10*10) AS decade
  FROM core.fct_disaster_area a
  JOIN core.dim_disaster d ON d.disaster_key = a.disaster_key
  JOIN core.dim_location l ON l.location_key = a.location_key
  WHERE l.county_fips <> '000'
),
c AS (
  SELECT f.location_key, f.total_paid, dt.year/10*10 AS decade
  FROM core.fct_nfip_claim f
  JOIN core.dim_location l ON l.location_key = f.location_key
  JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key
  WHERE l.county_fips <> '000'
)
SELECT c.decade::text || 's' AS loss_decade,
       count(*)                                            AS county_claims,
       count(x.location_key)                               AS in_county_with_decl,
       round(100.0*count(x.location_key)/count(*), 1)      AS pct_claims,
       round(100.0*sum(c.total_paid) FILTER (WHERE x.location_key IS NOT NULL)
             / nullif(sum(c.total_paid),0), 1)             AS pct_paid
FROM c
LEFT JOIN decl_county_decade x ON x.location_key = c.location_key AND x.decade = c.decade
GROUP BY ROLLUP (c.decade)
ORDER BY c.decade NULLS LAST;
