-- V005__flood_relevant_disasters.sql
-- Flood-relevant declarations: only these are candidates when matching NFIP claims to disasters.
-- * core.ref_incident_type: every OpenFEMA incident type, flagged flood-relevant or not. Seeded
--   with all 28 types in dim_disaster on 2026-11-30. The transform (02_dim_disaster) FAILS if
--   staging holds a type missing here, so a new FEMA type needs a migration that adds it.
-- * dim_disaster.is_flood_relevant / flood_relevance_reason, filled by 02_dim_disaster:
--   DR or EM, AND (incident type flagged here -> 'incident_type', or the title matches the flood
--   regex -> 'title'). FM and everything else: false / NULL.
-- Run as dw_migrator, same psql invocation as V001. Apply BEFORE deploying the transform that
-- reads these; then run `dw-etl transform --force` (the new columns stay false until it runs).

SET ROLE dw_owner;

CREATE TABLE core.ref_incident_type (
    incident_type      text     PRIMARY KEY,
    is_flood_relevant  boolean  NOT NULL,
    note               text
);

INSERT INTO core.ref_incident_type (incident_type, is_flood_relevant, note) VALUES
    ('Flood',               true,  NULL),
    ('Hurricane',           true,  NULL),
    ('Severe Storm',        true,  NULL),
    ('Coastal Storm',       true,  NULL),
    ('Tropical Storm',      true,  'type first used 2022-11; earlier tropical storms are filed under other types'),
    ('Tropical Depression', true,  NULL),
    ('Typhoon',             true,  NULL),
    ('Dam/Levee Break',     true,  NULL),
    ('Mud/Landslide',       true,  NULL),
    ('Tsunami',             true,  NULL),
    ('Biological',          false, 'COVID-19 declarations 2020-21; incident periods run to 2023-05-11'),
    ('Chemical',            false, NULL),
    ('Drought',             false, NULL),
    ('Earthquake',          false, NULL),
    ('Explosion',           false, NULL),
    ('Fire',                false, 'post-fire flooding/mudflow declarations qualify by title'),
    ('Fishing Losses',      false, NULL),
    ('Freezing',            false, NULL),
    ('Human Cause',         false, NULL),
    ('Other',               false, 'mixed bag; flood-related ones qualify by title'),
    ('Severe Ice Storm',    false, NULL),
    ('Snowstorm',           false, NULL),
    ('Straight-Line Winds', false, NULL),
    ('Terrorist',           false, NULL),
    ('Tornado',             false, 'tornado + flooding declarations qualify by title'),
    ('Toxic Substances',    false, NULL),
    ('Volcanic Eruption',   false, NULL),
    ('Winter Storm',        false, NULL);

-- Reference data is changed only by migrations: etl_writer reads it but gets no DML from the
-- core default privileges.
REVOKE INSERT, UPDATE, DELETE ON core.ref_incident_type FROM etl_writer;
GRANT SELECT ON core.ref_incident_type TO etl_writer, analyst_ro;

-- The analyst_ro default privileges were set up by hand at install time (2026-11-18) and were
-- never in a migration; restate the mart one here (idempotent) so it is in version control.
ALTER DEFAULT PRIVILEGES FOR ROLE dw_owner IN SCHEMA mart GRANT SELECT ON TABLES TO analyst_ro;

ALTER TABLE core.dim_disaster
    ADD COLUMN is_flood_relevant      boolean NOT NULL DEFAULT false,
    ADD COLUMN flood_relevance_reason text,
    ADD CONSTRAINT ck_dim_disaster_flood_reason
        CHECK (flood_relevance_reason IN ('incident_type', 'title')),
    ADD CONSTRAINT ck_dim_disaster_flood_reason_set
        CHECK (is_flood_relevant = (flood_relevance_reason IS NOT NULL)),
    ADD CONSTRAINT fk_dim_disaster_incident_type
        FOREIGN KEY (incident_type) REFERENCES core.ref_incident_type (incident_type);

INSERT INTO meta.schema_migrations (version) VALUES ('V005');
