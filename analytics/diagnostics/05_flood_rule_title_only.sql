-- 05_flood_rule_title_only.sql
-- Purpose: dry run of the flood-relevant rule. Lists every DR/EM declaration that qualifies
--          ONLY by its title (incident type not on the water list), with the claims it would
--          win under the new rule (flood-relevant candidates only, then DR / earliest declared /
--          disaster_number, as in 04_fct_nfip_claim.sql) and the claims it merely covers.
-- Date:    2026-11-30 (Phase 2 flood-relevant matching fix; read-only, run as analyst_ro)
--          Regex extended 2026-11-30: levees?, seismic (sea )?waves?, ice jams?, snow ?melt,
--          coastal storms?, typhoons?, hurricanes?, tropical storms?
-- Run with: SET work_mem = '256MB';
WITH fr AS (
  SELECT d.*,
         CASE WHEN d.incident_type IN ('Flood','Hurricane','Severe Storm','Coastal Storm',
                    'Tropical Storm','Tropical Depression','Typhoon','Dam/Levee Break',
                    'Mud/Landslide','Tsunami') THEN 'incident_type'
              WHEN d.title ~* '\m(flood(s|ing)?|mudslides?|mudflows?|debris flows?|landslides?|storm surge|levees?|dam (break|failure)|tsunami|tidal|seismic (sea )?waves?|ice jams?|snow ?melt|coastal storms?|typhoons?|hurricanes?|tropical storms?)\M'
                   THEN 'title' END AS reason
  FROM core.dim_disaster d
  WHERE d.declaration_type IN ('DR','EM')
),
claims AS (
  SELECT f.claim_key, f.location_key, dt.full_date AS loss_date
  FROM core.fct_nfip_claim f
  JOIN core.dim_location l ON l.location_key = f.location_key
  JOIN core.dim_date dt ON dt.date_key = f.loss_date_key
  WHERE l.county_fips <> '000'
),
cand AS (
  SELECT DISTINCT c.claim_key, fr.disaster_key, fr.declaration_type, fr.declaration_date,
         fr.disaster_number
  FROM claims c
  JOIN core.fct_disaster_area a ON a.location_key = c.location_key
  JOIN fr ON fr.disaster_key = a.disaster_key AND fr.reason IS NOT NULL
  WHERE c.loss_date BETWEEN fr.incident_begin_date
                        AND coalesce(fr.incident_end_date, fr.incident_begin_date + 30)
),
win AS (
  SELECT DISTINCT ON (claim_key) claim_key, disaster_key
  FROM cand
  ORDER BY claim_key, (declaration_type = 'DR') DESC, declaration_date, disaster_number
)
SELECT fr.disaster_number, fr.declaration_type AS decl, fr.incident_type, fr.state_code AS st,
       fr.declaration_date, fr.title,
       (SELECT count(*) FROM win w WHERE w.disaster_key = fr.disaster_key)  AS matched_claims,
       (SELECT count(*) FROM cand x WHERE x.disaster_key = fr.disaster_key) AS covered_claims
FROM fr
WHERE fr.reason = 'title'
ORDER BY matched_claims DESC, covered_claims DESC, fr.disaster_number;
