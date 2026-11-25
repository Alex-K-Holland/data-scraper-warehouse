-- V001__core_schema.sql
-- Source: OpenFEMA (DisasterDeclarationsSummaries v2, FimaNfipClaims v2)
-- Run as dw_migrator in a single transaction:
--   psql "host=192.168.1.21 dbname=dw user=dw_migrator sslmode=require" \
--        -v ON_ERROR_STOP=1 -1 -f migrations/V001__core_schema.sql

SET ROLE dw_owner;

-- ---------------------------------------------------------------------------
-- meta: migration tracking + incremental watermarks
-- ---------------------------------------------------------------------------
CREATE TABLE meta.schema_migrations (
    version     text        PRIMARY KEY,
    applied_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE meta.watermarks (
    dataset       text        PRIMARY KEY,          -- e.g. 'DisasterDeclarationsSummaries'
    last_refresh  timestamptz,                      -- max(lastRefresh) seen from the API
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- staging: raw API payloads, one current row per source record
-- ---------------------------------------------------------------------------
CREATE TABLE staging.openfema_raw (
    raw_id        bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dataset       text        NOT NULL,             -- OpenFEMA entity name
    source_id     text        NOT NULL,             -- record "id" from the API
    record_hash   text        NOT NULL,             -- hash of payload, detects changes
    payload       jsonb       NOT NULL,
    run_id        bigint      REFERENCES meta.etl_runs (run_id),
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_openfema_raw UNIQUE (dataset, source_id)
);
CREATE INDEX ix_openfema_raw_dataset_seen ON staging.openfema_raw (dataset, last_seen_at);

-- ---------------------------------------------------------------------------
-- core: dimensions
-- ---------------------------------------------------------------------------
CREATE TABLE core.dim_date (
    date_key     integer   PRIMARY KEY,             -- YYYYMMDD
    full_date    date      NOT NULL UNIQUE,
    year         smallint  NOT NULL,
    quarter      smallint  NOT NULL,
    month        smallint  NOT NULL,
    month_name   text      NOT NULL,
    day          smallint  NOT NULL,
    iso_dow      smallint  NOT NULL,                -- 1=Mon .. 7=Sun
    is_weekend   boolean   NOT NULL,
    federal_fy   smallint  NOT NULL                 -- federal FY starts Oct 1
);

INSERT INTO core.dim_date
SELECT to_char(d, 'YYYYMMDD')::int,
       d::date,
       extract(year    FROM d)::smallint,
       extract(quarter FROM d)::smallint,
       extract(month   FROM d)::smallint,
       to_char(d, 'FMMonth'),
       extract(day     FROM d)::smallint,
       extract(isodow  FROM d)::smallint,
       extract(isodow  FROM d) IN (6, 7),
       (extract(year FROM d) + CASE WHEN extract(month FROM d) >= 10 THEN 1 ELSE 0 END)::smallint
FROM generate_series('1950-01-01'::date, '2035-12-31'::date, interval '1 day') AS d;

CREATE TABLE core.dim_location (
    location_key  integer  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    fips5         char(5)  NOT NULL UNIQUE,         -- state (2) + county (3); county '000' = statewide
    state_fips    char(2)  NOT NULL,
    county_fips   char(3)  NOT NULL,
    state_code    char(2),                          -- e.g. 'FL'
    county_name   text,                             -- from OpenFEMA designatedArea
    is_statewide  boolean  GENERATED ALWAYS AS (county_fips = '000') STORED
);
CREATE INDEX ix_dim_location_state ON core.dim_location (state_code);

CREATE TABLE core.dim_disaster (
    disaster_key        integer  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    disaster_number     integer  NOT NULL UNIQUE,
    declaration_string  text,                       -- e.g. 'DR-4673-FL'
    declaration_type    char(2)  NOT NULL,          -- DR / EM / FM
    incident_type       text     NOT NULL,          -- Hurricane, Flood, Fire, ...
    title               text,
    state_code          char(2),
    declaration_date    date,
    incident_begin_date date,
    incident_end_date   date,
    closeout_date       date
);
CREATE INDEX ix_dim_disaster_type  ON core.dim_disaster (incident_type);
CREATE INDEX ix_dim_disaster_dates ON core.dim_disaster (incident_begin_date, incident_end_date);

-- ---------------------------------------------------------------------------
-- core: facts
-- ---------------------------------------------------------------------------

-- Grain: one row per OpenFEMA declaration summary record (disaster x designated area)
CREATE TABLE core.fct_disaster_area (
    disaster_area_key     bigint   GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_id             text     NOT NULL UNIQUE,
    disaster_key          integer  NOT NULL REFERENCES core.dim_disaster (disaster_key),
    location_key          integer  NOT NULL REFERENCES core.dim_location (location_key),
    declaration_date_key  integer  REFERENCES core.dim_date (date_key),
    designated_area       text,
    ih_program            boolean  NOT NULL DEFAULT false,  -- Individuals & Households
    ia_program            boolean  NOT NULL DEFAULT false,  -- Individual Assistance
    pa_program            boolean  NOT NULL DEFAULT false,  -- Public Assistance
    hm_program            boolean  NOT NULL DEFAULT false   -- Hazard Mitigation
);
CREATE INDEX ix_fda_disaster ON core.fct_disaster_area (disaster_key);
CREATE INDEX ix_fda_location ON core.fct_disaster_area (location_key);
CREATE INDEX ix_fda_date     ON core.fct_disaster_area (declaration_date_key);

-- Grain: one row per NFIP flood insurance claim
-- disaster_key is derived in the transform (county + loss date within incident period),
-- which is the cross-dataset join OpenFEMA itself doesn't provide.
CREATE TABLE core.fct_nfip_claim (
    claim_key           bigint        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source_id           text          NOT NULL UNIQUE,
    location_key        integer       REFERENCES core.dim_location (location_key),
    loss_date_key       integer       REFERENCES core.dim_date (date_key),
    disaster_key        integer       REFERENCES core.dim_disaster (disaster_key),
    flood_zone          text,
    occupancy_type      smallint,
    cause_of_damage     text,
    water_depth_in      numeric(8,2),
    building_damage     numeric(14,2),
    contents_damage     numeric(14,2),
    building_paid       numeric(14,2),
    contents_paid       numeric(14,2),
    icc_paid            numeric(14,2),
    building_coverage   numeric(14,2),
    contents_coverage   numeric(14,2),
    total_paid          numeric(14,2) GENERATED ALWAYS AS
                        (coalesce(building_paid,0) + coalesce(contents_paid,0) + coalesce(icc_paid,0)) STORED
);
CREATE INDEX ix_fnc_location ON core.fct_nfip_claim (location_key);
CREATE INDEX ix_fnc_loss     ON core.fct_nfip_claim (loss_date_key);
CREATE INDEX ix_fnc_disaster ON core.fct_nfip_claim (disaster_key);

-- ---------------------------------------------------------------------------
INSERT INTO meta.schema_migrations (version) VALUES ('V001');
