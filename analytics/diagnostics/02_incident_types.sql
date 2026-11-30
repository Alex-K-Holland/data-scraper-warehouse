-- 02_incident_types.sql
-- Purpose: list every incident_type in dim_disaster with declaration counts by type (DR/EM/FM)
--          and first/last declaration date, to check the water-related list's spelling and coverage.
-- Date:    2026-11-30 (Phase 2 match-quality audit; read-only, run as analyst_ro)
SELECT incident_type,
       count(*)                                         AS declarations,
       count(*) FILTER (WHERE declaration_type = 'DR')  AS dr,
       count(*) FILTER (WHERE declaration_type = 'EM')  AS em,
       count(*) FILTER (WHERE declaration_type = 'FM')  AS fm,
       min(declaration_date) AS first_decl, max(declaration_date) AS last_decl
FROM core.dim_disaster
GROUP BY 1
ORDER BY 2 DESC;
