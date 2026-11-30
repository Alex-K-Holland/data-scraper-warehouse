-- 04_payout_reconciliation.sql
-- Purpose: check that total_paid equals building + contents + ICC paid (nominal $), in total
--          and row by row, before using total_paid as the headline payout measure.
-- Date:    2026-11-30 (Phase 2 match-quality audit; read-only, run as analyst_ro)
SELECT sum(total_paid) AS total_paid,
       sum(coalesce(building_paid,0)+coalesce(contents_paid,0)+coalesce(icc_paid,0)) AS components,
       count(*) FILTER (WHERE total_paid IS DISTINCT FROM
             coalesce(building_paid,0)+coalesce(contents_paid,0)+coalesce(icc_paid,0)) AS mismatched_rows
FROM core.fct_nfip_claim;
