-- Declarations first (they carry names), then any county seen only in claims, then a
-- statewide row for each state that has claims with no county code.
WITH d AS (
    SELECT payload->>'fipsStateCode' AS sf, payload->>'fipsCountyCode' AS cf,
           payload->>'state' AS st, payload->>'designatedArea' AS area
      FROM staging.openfema_raw
     WHERE dataset = 'DisasterDeclarationsSummaries'
), counted AS (
    SELECT sf, cf, st, area, count(*) AS n FROM d GROUP BY 1, 2, 3, 4
), pick AS (
    SELECT DISTINCT ON (sf, cf) sf, cf, st,
           -- county '000' also covers tribal areas, so a designatedArea would mislead
           CASE WHEN cf = '000' THEN 'Statewide' ELSE area END AS area
      FROM counted ORDER BY sf, cf, n DESC, area, st
)
INSERT INTO core.dim_location AS t (fips5, state_fips, county_fips, state_code, county_name)
SELECT sf || cf, sf, cf, st, area FROM pick
ON CONFLICT (fips5) DO UPDATE
   SET state_code = excluded.state_code, county_name = excluded.county_name
 WHERE (t.state_code, t.county_name) IS DISTINCT FROM (excluded.state_code, excluded.county_name);

INSERT INTO core.dim_location (fips5, state_fips, county_fips, state_code)
SELECT DISTINCT ON (f) f, left(f, 2), right(f, 3), st
  FROM (SELECT payload->>'countyCode' AS f, payload->>'state' AS st, count(*) AS n
          FROM staging.openfema_raw
         WHERE dataset = 'NfipClaims' AND payload->>'countyCode' ~ '^\d{5}$'
         GROUP BY 1, 2) c
 ORDER BY f, (length(st) = 2) DESC NULLS LAST, n DESC, st
ON CONFLICT (fips5) DO NOTHING;

-- State FIPS comes from rows already here (claims carry only the postal code). 'UN' and other
-- unknown codes have no mapping; their claims go to the Unknown member '00000' (V004).
INSERT INTO core.dim_location (fips5, state_fips, county_fips, state_code, county_name)
SELECT m.state_fips || '000', m.state_fips, '000', m.state_code, 'Statewide'
  FROM (SELECT DISTINCT payload->>'state' AS st
          FROM staging.openfema_raw
         WHERE dataset = 'NfipClaims' AND nullif(payload->>'countyCode', '') IS NULL) c
  JOIN (SELECT DISTINCT ON (state_code) state_code, state_fips
          FROM core.dim_location WHERE state_code IS NOT NULL AND state_fips <> '00'
         GROUP BY 1, 2 ORDER BY state_code, count(*) DESC, state_fips) m
    ON m.state_code = c.st
ON CONFLICT (fips5) DO NOTHING;
