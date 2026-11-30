-- 01_matches_by_type.sql
-- Purpose: break down the claims currently matched to a disaster (fct_nfip_claim.disaster_key)
--          by declaration type and incident type, with claims, paid $M and share of matched.
--          Shows how many matches land on Biological (COVID-19), FM and other non-water types.
-- Date:    2026-11-30 (Phase 2 match-quality audit; read-only, run as analyst_ro)
SELECT d.declaration_type, d.incident_type,
       count(*)                                          AS claims,
       round(sum(f.total_paid)/1e6, 1)                   AS paid_musd,
       round(100.0*count(*)/sum(count(*)) OVER (), 2)    AS pct_of_matched
FROM core.fct_nfip_claim f
JOIN core.dim_disaster d USING (disaster_key)
GROUP BY 1, 2
ORDER BY claims DESC;
