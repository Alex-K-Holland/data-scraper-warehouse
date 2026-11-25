-- V002__seen_and_mart_views.sql
-- Snapshot tracking table + mart views. Views are DDL, so they live here and not in the
-- etl_writer transform (etl_writer has no privileges on mart).
-- Run as dw_migrator, same psql invocation as V001.

SET ROLE dw_owner;

-- ids seen by an in-progress full load; emptied when the load completes.
CREATE TABLE staging.openfema_seen (
    run_id     bigint NOT NULL REFERENCES meta.etl_runs (run_id),
    source_id  text   NOT NULL,
    PRIMARY KEY (run_id, source_id)
);

-- Disasters are counted in the year of declaration, claims in the year of loss.
CREATE VIEW mart.v_county_year_summary AS
WITH d AS (
    SELECT a.location_key, dt.year, count(DISTINCT a.disaster_key) AS disasters
      FROM core.fct_disaster_area a
      JOIN core.dim_date dt ON dt.date_key = a.declaration_date_key
     GROUP BY 1, 2
), c AS (
    SELECT f.location_key, dt.year, count(*) AS claims, sum(f.total_paid) AS total_paid
      FROM core.fct_nfip_claim f
      JOIN core.dim_date dt ON dt.date_key = f.loss_date_key
     WHERE f.location_key IS NOT NULL
     GROUP BY 1, 2
)
SELECT l.fips5, l.state_code, l.county_name, l.is_statewide, year,
       coalesce(d.disasters, 0)  AS disasters,
       coalesce(c.claims, 0)     AS claims,
       coalesce(c.total_paid, 0) AS total_paid
  FROM d FULL JOIN c USING (location_key, year)
  JOIN core.dim_location l USING (location_key);

CREATE VIEW mart.v_disaster_claims AS
SELECT d.disaster_number, d.declaration_string, d.declaration_type, d.incident_type, d.title,
       d.state_code, d.declaration_date,
       coalesce(c.claims, 0)     AS claims,
       coalesce(c.total_paid, 0) AS total_paid
  FROM core.dim_disaster d
  LEFT JOIN (SELECT disaster_key, count(*) AS claims, sum(total_paid) AS total_paid
               FROM core.fct_nfip_claim WHERE disaster_key IS NOT NULL
              GROUP BY 1) c USING (disaster_key);

CREATE VIEW mart.v_state_incident_types AS
SELECT d.state_code, d.incident_type,
       count(*)                                           AS disasters,
       count(*) FILTER (WHERE d.declaration_type = 'DR')  AS major_disasters,
       min(d.declaration_date)                            AS first_declared,
       max(d.declaration_date)                            AS last_declared
  FROM core.dim_disaster d
 GROUP BY 1, 2;

GRANT SELECT ON mart.v_county_year_summary, mart.v_disaster_claims,
                mart.v_state_incident_types TO analyst_ro;

INSERT INTO meta.schema_migrations (version) VALUES ('V002');
