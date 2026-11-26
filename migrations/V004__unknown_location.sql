-- V004__unknown_location.sql
-- Unknown member of dim_location ('00000', state 'UN'): claims with no resolvable location
-- (state 'UN', or a state/county code with no dim_location row) point to it instead of NULL,
-- so they are counted in the mart. fct_nfip_claim.location_key becomes NOT NULL.
-- Run as dw_migrator, same psql invocation as V001. Deploy the matching 04_fct_nfip_claim.sql
-- (falls back to '00000') first: the old transform writes NULLs and would now fail.

SET ROLE dw_owner;

-- '00000' splits as state '00' + county '000'; it is not a statewide row.
ALTER TABLE core.dim_location
      ALTER COLUMN is_statewide SET EXPRESSION AS (county_fips = '000' AND state_fips <> '00');

INSERT INTO core.dim_location (fips5, state_fips, county_fips, state_code, county_name)
VALUES ('00000', '00', '000', 'UN', 'Unknown');

UPDATE core.fct_nfip_claim
   SET location_key = (SELECT location_key FROM core.dim_location WHERE fips5 = '00000')
 WHERE location_key IS NULL;

ALTER TABLE core.fct_nfip_claim ALTER COLUMN location_key SET NOT NULL;

-- Same view, without the location_key IS NOT NULL filter (now always true).
CREATE OR REPLACE VIEW mart.v_county_year_summary AS
WITH d AS (
    SELECT a.location_key, dt.year, count(DISTINCT a.disaster_key) AS disasters
      FROM core.fct_disaster_area a
      JOIN core.dim_date dt ON dt.date_key = a.declaration_date_key
     GROUP BY 1, 2
), c AS (
    SELECT f.location_key, dt.year, count(*) AS claims, sum(f.total_paid) AS total_paid
      FROM core.fct_nfip_claim f
      JOIN core.dim_date dt ON dt.date_key = f.loss_date_key
     GROUP BY 1, 2
)
SELECT l.fips5, l.state_code, l.county_name, l.is_statewide, year,
       coalesce(d.disasters, 0)  AS disasters,
       coalesce(c.claims, 0)     AS claims,
       coalesce(c.total_paid, 0) AS total_paid
  FROM d FULL JOIN c USING (location_key, year)
  JOIN core.dim_location l USING (location_key);

INSERT INTO meta.schema_migrations (version) VALUES ('V004');
