-- 02_near_miss_sensitivity.sql
-- Purpose: robustness check for the headline (01_outside_declared_by_state_period.sql). For each
--          OUTSIDE claim (loss year >= 1986, has a county, disaster_key NULL) find the gap in days to
--          the nearest flood-relevant DR/EM incident window in the same county, before or after:
--              window = incident_begin_date .. coalesce(incident_end_date, incident_begin_date + 30)
--              gap    = greatest(begin - loss_date, loss_date - window_end)   (>= 1 for outside claims)
--          Windows come from fct_disaster_area x dim_disaster.is_flood_relevant, the same candidate
--          set the 04_fct_nfip_claim match uses. Buckets: 1-7, 8-30, 31-90, >90 days, and 'none'
--          (no flood-relevant declaration ever designated that county).
-- Output:  (a) per bucket, nationally (period 'ALL') and by period: outside claims, % of outside
--              claims, outside $, % of outside $;
--          (b) headline sensitivity: claims within 1-7 days treated as matched (windows padded
--              +/-7 days). FOOTNOTE ONLY: the matching rule is not changed.
-- Date:    2026-11-30 (read-only, run as analyst_ro). Run with: SET work_mem = '256MB';
WITH claim AS (
  SELECT f.location_key, dt.full_date AS loss_date, f.total_paid,
         CASE WHEN f.disaster_key IS NOT NULL THEN 'matched'
              WHEN l.county_fips <> '000'     THEN 'outside'
              ELSE 'no_county' END AS bucket,
         CASE WHEN dt.year BETWEEN 1986 AND 1989 THEN '1986-89'
              WHEN dt.year >= 2020              THEN '2020-26'
              ELSE (dt.year/10*10)::text || 's' END AS period
  FROM core.fct_nfip_claim f
  JOIN core.dim_location l ON l.location_key = f.location_key
  JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key
  WHERE dt.year >= 1986
),
win AS (   -- flood-relevant windows per county
  SELECT DISTINCT a.location_key, d.incident_begin_date AS wb,
         coalesce(d.incident_end_date, d.incident_begin_date + 30) AS we
  FROM core.fct_disaster_area a
  JOIN core.dim_disaster d ON d.disaster_key = a.disaster_key AND d.is_flood_relevant
),
pair AS (  -- distinct (county, loss date) among outside claims -> nearest gap
  SELECT p.location_key, p.loss_date,
         (SELECT min(greatest(w.wb - p.loss_date, p.loss_date - w.we))
            FROM win w WHERE w.location_key = p.location_key) AS gap_days
  FROM (SELECT DISTINCT location_key, loss_date FROM claim WHERE bucket = 'outside') p
),
o AS (
  SELECT c.period, c.total_paid, p.gap_days,
         CASE WHEN p.gap_days IS NULL THEN '5 none'
              WHEN p.gap_days <= 0    THEN '0 inside?!'   -- must be empty
              WHEN p.gap_days <= 7    THEN '1 1-7'
              WHEN p.gap_days <= 30   THEN '2 8-30'
              WHEN p.gap_days <= 90   THEN '3 31-90'
              ELSE '4 >90' END AS gap_bucket
  FROM claim c JOIN pair p USING (location_key, loss_date)
  WHERE c.bucket = 'outside'
),
by_bucket AS (
  SELECT coalesce(period, 'ALL') AS period, gap_bucket,
         count(*) AS claims, sum(total_paid) AS paid,
         round(100.0 * count(*) / sum(count(*)) OVER (PARTITION BY coalesce(period, 'ALL')), 1)
           AS pct_outside_claims,
         round(100.0 * sum(total_paid)
               / sum(sum(total_paid)) OVER (PARTITION BY coalesce(period, 'ALL')), 1)
           AS pct_outside_paid
  FROM o
  GROUP BY GROUPING SETS ((period, gap_bucket), (gap_bucket))
),
sens AS (  -- headline now vs. with windows padded +/-7 days (1-7 day near misses become matched)
  SELECT coalesce(c.period, 'ALL') AS period,
         count(*) FILTER (WHERE c.bucket = 'outside')                          AS outside,
         count(*) FILTER (WHERE c.bucket = 'outside' AND o7.near)              AS outside_1_7,
         round(100.0 * count(*) FILTER (WHERE c.bucket = 'outside')
               / count(*) FILTER (WHERE c.bucket <> 'no_county'), 1)          AS pct_claims_now,
         round(100.0 * count(*) FILTER (WHERE c.bucket = 'outside' AND NOT coalesce(o7.near, false))
               / count(*) FILTER (WHERE c.bucket <> 'no_county'), 1)          AS pct_claims_pad7,
         round(100.0 * sum(c.total_paid) FILTER (WHERE c.bucket = 'outside')
               / sum(c.total_paid) FILTER (WHERE c.bucket <> 'no_county'), 1) AS pct_paid_now,
         round(100.0 * sum(c.total_paid) FILTER (WHERE c.bucket = 'outside'
                                                 AND NOT coalesce(o7.near, false))
               / sum(c.total_paid) FILTER (WHERE c.bucket <> 'no_county'), 1) AS pct_paid_pad7
  FROM claim c
  LEFT JOIN (SELECT location_key, loss_date, gap_days <= 7 AS near FROM pair) o7
         ON c.bucket = 'outside' AND o7.location_key = c.location_key
        AND o7.loss_date = c.loss_date
  GROUP BY ROLLUP (c.period)
)
SELECT part, period, substr(bucket, 3) AS bucket, claims, paid_musd, pct_outside_claims,
       pct_outside_paid, outside_1_7, pct_claims_now, pct_claims_pad7, pct_paid_now, pct_paid_pad7
FROM (
SELECT 'gap' AS part, period, gap_bucket AS bucket, claims,
       round(paid / 1e6, 1) AS paid_musd, pct_outside_claims, pct_outside_paid,
       NULL::bigint AS outside_1_7, NULL::numeric AS pct_claims_now, NULL::numeric AS pct_claims_pad7,
       NULL::numeric AS pct_paid_now, NULL::numeric AS pct_paid_pad7
FROM by_bucket
UNION ALL
SELECT 'sensitivity_pad7', period, NULL, outside, NULL, NULL, NULL, outside_1_7,
       pct_claims_now, pct_claims_pad7, pct_paid_now, pct_paid_pad7
FROM sens
) r
ORDER BY part, period = 'ALL' DESC, period, r.bucket;
