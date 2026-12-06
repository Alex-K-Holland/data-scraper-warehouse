-- V009__open_period_by_decade.sql
-- Year rollover: mv_outside_state_period's last period was the fixed label '2020-26'
-- (CASE ... WHEN year >= 2020 THEN '2020-26'), so a 2027 loss would have been filed under
-- "2020-26". Periods are now derived from the loss year alone: '1986-89', then one period per
-- decade ('1990s', '2000s', '2010s', '2020s', '2030s', ...). Which period is open ("to date") is
-- not stored: it is the decade of the latest loss year in the data, decided by the export and
-- the website. Same columns, same order; only the period key of 2020+ rows changes
-- ('2020-26' -> '2020s'). The MV is recreated (populated here), with its unique index, grants
-- and MAINTAIN. analytics/headline/01_outside_declared_by_state_period.sql changes in step
-- (tests/test_marts_prod.py compares the two).
-- Run as dw_migrator, same psql invocation as V001 (single transaction, -1).

SET ROLE dw_owner;

DROP MATERIALIZED VIEW mart.mv_outside_state_period;

CREATE MATERIALIZED VIEW mart.mv_outside_state_period AS
WITH c AS (
    SELECT coalesce(l.state_code, 'UN') AS state_code,
           CASE WHEN dt.year BETWEEN 1986 AND 1989 THEN '1986-89'
                ELSE (dt.year / 10 * 10)::text || 's' END AS period,
           f.match_status AS s,
           f.total_paid   AS paid
      FROM core.fct_nfip_claim f
      JOIN core.dim_location l ON l.location_key = f.location_key
      JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key
     WHERE dt.year >= 1986
), g AS (
    SELECT coalesce(state_code, 'ALL') AS state,
           coalesce(period, 'ALL')     AS period,
           count(*)                                               AS claims,
           count(*) FILTER (WHERE s = 'matched')                  AS matched,
           count(*) FILTER (WHERE s = 'outside_state_declared')   AS outside_state_declared,
           count(*) FILTER (WHERE s = 'outside_undeclared')       AS outside_undeclared,
           count(*) FILTER (WHERE s = 'no_county')                AS no_county,
           sum(paid)                                                           AS paid_total,
           coalesce(sum(paid) FILTER (WHERE s = 'matched'), 0)                 AS paid_matched,
           coalesce(sum(paid) FILTER (WHERE s = 'outside_state_declared'), 0)  AS paid_outside_state_declared,
           coalesce(sum(paid) FILTER (WHERE s = 'outside_undeclared'), 0)      AS paid_outside_undeclared,
           coalesce(sum(paid) FILTER (WHERE s = 'no_county'), 0)               AS paid_no_county
      FROM c
     GROUP BY GROUPING SETS ((state_code, period), (state_code), (period), ())
)
SELECT state, period, claims, matched, outside_state_declared, outside_undeclared, no_county,
       round(100.0 * (outside_state_declared + outside_undeclared)
             / nullif(claims - no_county, 0), 1)                                AS pct_outside_upper_claims,
       round(100.0 * outside_undeclared / nullif(claims - no_county, 0), 1)     AS pct_outside_lower_claims,
       round(100.0 * (paid_outside_state_declared + paid_outside_undeclared)
             / nullif(paid_total - paid_no_county, 0), 1)                       AS pct_outside_upper_paid,
       round(100.0 * paid_outside_undeclared
             / nullif(paid_total - paid_no_county, 0), 1)                       AS pct_outside_lower_paid,
       round(100.0 * no_county / nullif(claims, 0), 1)                          AS pct_no_county,
       claims < 100                                                             AS is_small_cell,
       paid_total, paid_matched, paid_outside_state_declared, paid_outside_undeclared,
       paid_no_county,
       round(paid_matched / nullif(matched, 0), 0)                              AS avg_paid_matched,
       round(paid_outside_state_declared / nullif(outside_state_declared, 0), 0)
                                                                                AS avg_paid_outside_state_declared,
       round(paid_outside_undeclared / nullif(outside_undeclared, 0), 0)        AS avg_paid_outside_undeclared
  FROM g;

CREATE UNIQUE INDEX ux_mv_outside_state_period ON mart.mv_outside_state_period (state, period);

-- Grants (the recreated MV lost its own).
GRANT SELECT ON mart.mv_outside_state_period TO analyst_ro;
GRANT MAINTAIN ON mart.mv_outside_state_period TO etl_writer;

INSERT INTO meta.schema_migrations (version) VALUES ('V009');
