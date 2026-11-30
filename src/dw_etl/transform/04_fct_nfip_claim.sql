-- Paid amounts are gross (amountPaidOn*), not net of recoveries. waterDepth is inches.
-- Claims with no county code go to their state's statewide row (created by 01_dim_location).
-- Anything still unresolved (state 'UN', unknown codes) goes to the Unknown member '00000' (V004).
CREATE TEMP TABLE _statewide ON COMMIT DROP AS
SELECT DISTINCT ON (state_code) state_code::text AS state_code, location_key
  FROM core.dim_location WHERE is_statewide AND state_code IS NOT NULL
 ORDER BY state_code, fips5;

CREATE TEMP TABLE _claim ON COMMIT DROP AS
SELECT r.source_id, coalesce(l.location_key, s.location_key, u.location_key) AS location_key,
       nullif(r.payload->>'countyCode', '') IS NULL AS statewide,
       l.location_key IS NULL AND s.location_key IS NULL AS unresolved,
       ((r.payload->>'dateOfLoss')::timestamptz AT TIME ZONE 'UTC')::date AS loss_date,
       coalesce(r.payload->>'ratedFloodZone', r.payload->>'floodZoneCurrent') AS flood_zone,
       (r.payload->>'occupancyType')::smallint AS occupancy_type,
       r.payload->>'causeOfDamage' AS cause_of_damage,
       (r.payload->>'waterDepth')::numeric AS water_depth_in,
       (r.payload->>'buildingDamageAmount')::numeric AS building_damage,
       (r.payload->>'contentsDamageAmount')::numeric AS contents_damage,
       (r.payload->>'amountPaidOnBuildingClaim')::numeric AS building_paid,
       (r.payload->>'amountPaidOnContentsClaim')::numeric AS contents_paid,
       (r.payload->>'amountPaidOnIncreasedCostOfComplianceClaim')::numeric AS icc_paid,
       (r.payload->>'totalBuildingInsuranceCoverage')::numeric AS building_coverage,
       (r.payload->>'totalContentsInsuranceCoverage')::numeric AS contents_coverage
  FROM staging.openfema_raw r
  LEFT JOIN core.dim_location l ON l.fips5 = r.payload->>'countyCode'
  LEFT JOIN _statewide s
         ON nullif(r.payload->>'countyCode', '') IS NULL AND s.state_code = r.payload->>'state'
  LEFT JOIN core.dim_location u ON u.fips5 = '00000'
 WHERE r.dataset = 'NfipClaims';
ANALYZE _claim;

-- One match per distinct (county, loss date), among flood-relevant declarations only
-- (dim_disaster.is_flood_relevant, V005: DR/EM with a water incident type or a flood title), so a
-- COVID or fire declaration can neither capture a claim nor displace a flood declaration in the
-- tiebreak: DR preferred, then earliest declared.
-- Statewide claims are not matched: county '000' declarations include tribal areas. Nor are
-- claims at the Unknown member.
CREATE TEMP TABLE _match ON COMMIT DROP AS
SELECT DISTINCT ON (c.location_key, c.loss_date) c.location_key, c.loss_date, d.disaster_key
  FROM (SELECT DISTINCT location_key, loss_date FROM _claim
         WHERE NOT statewide AND NOT unresolved) c
  JOIN (SELECT DISTINCT location_key, disaster_key FROM core.fct_disaster_area) a
    USING (location_key)
  JOIN core.dim_disaster d
    ON d.disaster_key = a.disaster_key
   AND d.is_flood_relevant
   AND c.loss_date BETWEEN d.incident_begin_date
                       AND coalesce(d.incident_end_date, d.incident_begin_date + 30)
 ORDER BY c.location_key, c.loss_date, (d.declaration_type = 'DR') DESC,
          d.declaration_date, d.disaster_number;
ANALYZE _match;

-- No county match, but the claim has a county (location county_fips <> '000'): is a flood-relevant
-- DR/EM declared in the same state (any designated area, statewide '000' included) active on the
-- loss date? Same window and tiebreak as _match. Such claims are 'outside_state_declared' (likely
-- a designation gap) rather than 'outside_undeclared'. Claims without a county get no state check.
CREATE TEMP TABLE _state_match ON COMMIT DROP AS
SELECT DISTINCT ON (o.state_code, o.loss_date) o.state_code, o.loss_date, d.disaster_key
  FROM (SELECT DISTINCT l.state_code, c.loss_date
          FROM _claim c
          JOIN core.dim_location l ON l.location_key = c.location_key
          LEFT JOIN _match m ON m.location_key = c.location_key AND m.loss_date = c.loss_date
         WHERE m.location_key IS NULL AND l.county_fips <> '000') o
  JOIN core.dim_disaster d
    ON d.is_flood_relevant
   AND d.state_code = o.state_code
   AND o.loss_date BETWEEN d.incident_begin_date
                       AND coalesce(d.incident_end_date, d.incident_begin_date + 30)
 ORDER BY o.state_code, o.loss_date, (d.declaration_type = 'DR') DESC, d.declaration_date,
          d.disaster_number;
ANALYZE _state_match;

DELETE FROM core.fct_nfip_claim f
 WHERE NOT EXISTS (SELECT 1 FROM _claim c WHERE c.source_id = f.source_id);

INSERT INTO core.fct_nfip_claim AS t (source_id, location_key, loss_date_key, disaster_key,
    flood_zone, occupancy_type, cause_of_damage, water_depth_in, building_damage,
    contents_damage, building_paid, contents_paid, icc_paid, building_coverage, contents_coverage,
    match_status, state_disaster_key)
SELECT c.source_id, c.location_key, dt.date_key, m.disaster_key, c.flood_zone, c.occupancy_type,
       c.cause_of_damage, c.water_depth_in, c.building_damage, c.contents_damage,
       c.building_paid, c.contents_paid, c.icc_paid, c.building_coverage, c.contents_coverage,
       CASE WHEN m.disaster_key IS NOT NULL  THEN 'matched'
            WHEN l.county_fips = '000'       THEN 'no_county'
            WHEN sm.disaster_key IS NOT NULL THEN 'outside_state_declared'
            ELSE 'outside_undeclared' END,
       CASE WHEN m.disaster_key IS NULL AND l.county_fips <> '000' THEN sm.disaster_key END
  FROM _claim c
  JOIN core.dim_location l ON l.location_key = c.location_key
  LEFT JOIN core.dim_date dt ON dt.full_date = c.loss_date
  LEFT JOIN _match m ON m.location_key = c.location_key AND m.loss_date = c.loss_date
  LEFT JOIN _state_match sm ON sm.state_code = l.state_code AND sm.loss_date = c.loss_date
ON CONFLICT (source_id) DO UPDATE SET
    location_key = excluded.location_key, loss_date_key = excluded.loss_date_key,
    disaster_key = excluded.disaster_key, flood_zone = excluded.flood_zone,
    occupancy_type = excluded.occupancy_type, cause_of_damage = excluded.cause_of_damage,
    water_depth_in = excluded.water_depth_in, building_damage = excluded.building_damage,
    contents_damage = excluded.contents_damage, building_paid = excluded.building_paid,
    contents_paid = excluded.contents_paid, icc_paid = excluded.icc_paid,
    building_coverage = excluded.building_coverage, contents_coverage = excluded.contents_coverage,
    match_status = excluded.match_status, state_disaster_key = excluded.state_disaster_key
WHERE (t.location_key, t.loss_date_key, t.disaster_key, t.flood_zone, t.occupancy_type,
       t.cause_of_damage, t.water_depth_in, t.building_damage, t.contents_damage,
       t.building_paid, t.contents_paid, t.icc_paid, t.building_coverage, t.contents_coverage,
       t.match_status, t.state_disaster_key)
   IS DISTINCT FROM
      (excluded.location_key, excluded.loss_date_key, excluded.disaster_key, excluded.flood_zone,
       excluded.occupancy_type, excluded.cause_of_damage, excluded.water_depth_in,
       excluded.building_damage, excluded.contents_damage, excluded.building_paid,
       excluded.contents_paid, excluded.icc_paid, excluded.building_coverage,
       excluded.contents_coverage, excluded.match_status, excluded.state_disaster_key);
