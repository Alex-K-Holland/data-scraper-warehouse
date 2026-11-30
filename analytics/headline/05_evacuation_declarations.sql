-- 05_evacuation_declarations.sql
-- Purpose: false-match check. Host-state evacuation declarations (e.g. EM-3262 "HURRICANE KATRINA
--          EVACUATION") carry the storm's incident type (Hurricane), so they pass the
--          flood-relevance rule (V005) and can match claims in states the storm never reached.
--   (a) every flood-relevant declaration whose title matches 'evacuat' (case-insensitive):
--       window, designated counties, claims matched (disaster_key) and claims attributed as
--       outside_state_declared (state_disaster_key).
--   (b) flood-relevant EMs typed Hurricane / Tropical Storm with NO flood-relevant DR in the same
--       state whose incident window overlaps the EM's (proxy for "no DR for the same storm"):
--       count and claims only, split by evacuation title or not. Report only.
--   (c) dry run: national upper / lower shares (1986+) if evacuation-titled declarations were
--       not flood-relevant. Claims whose county match or state declaration is an evacuation
--       declaration are re-matched against the remaining flood-relevant declarations with the
--       production rule and tiebreak (04_fct_nfip_claim); all other claims cannot change.
-- Date:    2026-11-30 (read-only, run as analyst_ro). Run with: SET work_mem = '256MB';

-- (a) ---------------------------------------------------------------------------------------
SELECT d.disaster_number, d.declaration_type AS type, d.incident_type, d.state_code AS state,
       d.title, d.incident_begin_date, coalesce(d.incident_end_date, d.incident_begin_date + 30)
         AS window_end, d.flood_relevance_reason AS reason,
       (SELECT count(DISTINCT a.location_key) FROM core.fct_disaster_area a
          JOIN core.dim_location l ON l.location_key = a.location_key
         WHERE a.disaster_key = d.disaster_key AND l.county_fips <> '000') AS designated_counties,
       (SELECT count(*) FROM core.fct_nfip_claim f WHERE f.disaster_key = d.disaster_key)
         AS claims_matched,
       (SELECT coalesce(round(sum(total_paid) / 1e6, 2), 0) FROM core.fct_nfip_claim f
         WHERE f.disaster_key = d.disaster_key) AS matched_musd,
       (SELECT count(*) FROM core.fct_nfip_claim f WHERE f.state_disaster_key = d.disaster_key)
         AS claims_state_declared
FROM core.dim_disaster d
WHERE d.is_flood_relevant AND d.title ~* 'evacuat'
ORDER BY claims_matched DESC, claims_state_declared DESC, d.disaster_number;

-- (b) ---------------------------------------------------------------------------------------
WITH em AS (
  SELECT d.*, coalesce(d.incident_end_date, d.incident_begin_date + 30) AS we
  FROM core.dim_disaster d
  WHERE d.is_flood_relevant AND d.declaration_type = 'EM'
    AND d.incident_type IN ('Hurricane', 'Tropical Storm')
    AND NOT EXISTS (
      SELECT 1 FROM core.dim_disaster r
      WHERE r.is_flood_relevant AND r.declaration_type = 'DR' AND r.state_code = d.state_code
        AND r.incident_begin_date <= coalesce(d.incident_end_date, d.incident_begin_date + 30)
        AND coalesce(r.incident_end_date, r.incident_begin_date + 30) >= d.incident_begin_date)
)
SELECT em.title ~* 'evacuat'                                              AS evacuation_title,
       count(DISTINCT em.disaster_key)                                       AS ems,
       count(DISTINCT em.disaster_key) FILTER (WHERE f.claim_key IS NOT NULL) AS ems_with_claims,
       count(f.claim_key) FILTER (WHERE f.disaster_key = em.disaster_key)       AS claims_matched,
       count(f.claim_key) FILTER (WHERE f.state_disaster_key = em.disaster_key) AS claims_state_declared,
       round(coalesce(sum(f.total_paid), 0) / 1e6, 1)                       AS paid_musd
FROM em
LEFT JOIN core.fct_nfip_claim f
       ON f.disaster_key = em.disaster_key OR f.state_disaster_key = em.disaster_key
GROUP BY 1
ORDER BY 1;

-- (c) ---------------------------------------------------------------------------------------
WITH ev AS (SELECT disaster_key FROM core.dim_disaster WHERE is_flood_relevant AND title ~* 'evacuat'),
fr AS (     -- flood-relevant without the evacuation declarations
  SELECT d.* FROM core.dim_disaster d
  WHERE d.is_flood_relevant AND d.disaster_key NOT IN (SELECT disaster_key FROM ev)
),
base AS (
  SELECT f.claim_key, f.location_key, f.total_paid, f.match_status, f.disaster_key,
         f.state_disaster_key, l.state_code, l.county_fips, dt.full_date AS loss_date
  FROM core.fct_nfip_claim f
  JOIN core.dim_location l ON l.location_key = f.location_key
  JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key
  WHERE dt.year >= 1986
),
hit AS (    -- the only claims whose status can change
  SELECT * FROM base
  WHERE disaster_key IN (SELECT disaster_key FROM ev)
     OR state_disaster_key IN (SELECT disaster_key FROM ev)
),
cm AS (     -- county re-match (same rule and tiebreak as 04_fct_nfip_claim)
  SELECT DISTINCT ON (p.location_key, p.loss_date) p.location_key, p.loss_date, d.disaster_key
  FROM (SELECT DISTINCT location_key, loss_date FROM hit WHERE county_fips <> '000') p
  JOIN (SELECT DISTINCT location_key, disaster_key FROM core.fct_disaster_area) a USING (location_key)
  JOIN fr d ON d.disaster_key = a.disaster_key
   AND p.loss_date BETWEEN d.incident_begin_date AND coalesce(d.incident_end_date, d.incident_begin_date + 30)
  ORDER BY p.location_key, p.loss_date, (d.declaration_type = 'DR') DESC, d.declaration_date, d.disaster_number
),
sm AS (     -- state check
  SELECT DISTINCT ON (p.state_code, p.loss_date) p.state_code, p.loss_date, d.disaster_key
  FROM (SELECT DISTINCT state_code, loss_date FROM hit WHERE county_fips <> '000') p
  JOIN fr d ON d.state_code = p.state_code
   AND p.loss_date BETWEEN d.incident_begin_date AND coalesce(d.incident_end_date, d.incident_begin_date + 30)
  ORDER BY p.state_code, p.loss_date, (d.declaration_type = 'DR') DESC, d.declaration_date, d.disaster_number
),
new AS (
  SELECT h.claim_key,
         CASE WHEN h.match_status = 'matched' AND cm.disaster_key IS NOT NULL THEN 'matched'
              WHEN h.match_status = 'matched' AND h.disaster_key NOT IN (SELECT disaster_key FROM ev)
                   THEN 'matched'
              WHEN sm.disaster_key IS NOT NULL THEN 'outside_state_declared'
              ELSE 'outside_undeclared' END AS new_status
  FROM hit h
  LEFT JOIN cm ON cm.location_key = h.location_key AND cm.loss_date = h.loss_date
  LEFT JOIN sm ON sm.state_code = h.state_code AND sm.loss_date = h.loss_date
),
x AS (
  SELECT b.total_paid, b.match_status AS old_status, coalesce(n.new_status, b.match_status) AS new_status
  FROM base b LEFT JOIN new n USING (claim_key)
)
SELECT 'transitions' AS part, old_status, new_status, count(*) AS claims,
       round(sum(total_paid) / 1e6, 1) AS paid_musd,
       NULL::numeric AS upper_claims, NULL::numeric AS lower_claims,
       NULL::numeric AS upper_paid, NULL::numeric AS lower_paid
FROM x WHERE old_status <> new_status GROUP BY 2, 3
UNION ALL
SELECT 'national_' || v, NULL, NULL, NULL, NULL,
       round(100.0 * count(*) FILTER (WHERE s LIKE 'outside%') / count(*) FILTER (WHERE s <> 'no_county'), 2),
       round(100.0 * count(*) FILTER (WHERE s = 'outside_undeclared') / count(*) FILTER (WHERE s <> 'no_county'), 2),
       round(100.0 * sum(total_paid) FILTER (WHERE s LIKE 'outside%') / sum(total_paid) FILTER (WHERE s <> 'no_county'), 2),
       round(100.0 * sum(total_paid) FILTER (WHERE s = 'outside_undeclared') / sum(total_paid) FILTER (WHERE s <> 'no_county'), 2)
FROM (SELECT 'now' AS v, old_status AS s, total_paid FROM x
      UNION ALL SELECT 'without_evacuation', new_status, total_paid FROM x) y
GROUP BY v
ORDER BY part, old_status, new_status;
