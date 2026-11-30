-- Fail loudly on an incident type missing from core.ref_incident_type (V005): a new FEMA type
-- must be classified (flood-relevant or not) by a migration before it can load. This rolls back
-- the file and stops the transform, so 03/04 do not run either.
DO $$
DECLARE missing text;
BEGIN
    SELECT string_agg(DISTINCT s.t, ', ') INTO missing
      FROM (SELECT payload->>'incidentType' AS t FROM staging.openfema_raw
             WHERE dataset = 'DisasterDeclarationsSummaries') s
     WHERE NOT EXISTS (SELECT 1 FROM core.ref_incident_type r WHERE r.incident_type = s.t);
    IF missing IS NOT NULL THEN
        RAISE EXCEPTION 'incident type(s) not in core.ref_incident_type: %', missing
              USING HINT = 'Add them (is_flood_relevant true/false) in a new migration, '
                           'then run the transform again.';
    END IF;
END $$;

-- Flood-relevant: DR or EM, and the incident type is flagged in core.ref_incident_type
-- ('incident_type') or the title names a flood hazard ('title'). \m \M are word boundaries, so
-- "dam" does not match "damage".
-- Exclusion (V007), overriding both inclusions: a title matching \mevacuat (host-state evacuation
-- declarations such as "HURRICANE KATRINA EVACUATION") is NOT flood-relevant; the reason is
-- recorded as 'excluded_title' when the declaration would otherwise have qualified.
WITH d AS (
    SELECT (payload->>'disasterNumber')::int AS num, payload AS p
      FROM staging.openfema_raw WHERE dataset = 'DisasterDeclarationsSummaries'
), dates AS (
    SELECT num,
           min((p->>'declarationDate')::timestamptz AT TIME ZONE 'UTC')::date AS declared,
           min((p->>'incidentBeginDate')::timestamptz AT TIME ZONE 'UTC')::date AS began,
           max((p->>'incidentEndDate')::timestamptz AT TIME ZONE 'UTC')::date AS ended,
           max((p->>'disasterCloseoutDate')::timestamptz AT TIME ZONE 'UTC')::date AS closed
      FROM d GROUP BY num
), head AS (
    SELECT DISTINCT ON (num) num, p FROM d ORDER BY num, p->>'lastRefresh' DESC, p->>'id'
)
INSERT INTO core.dim_disaster AS t (disaster_number, declaration_string, declaration_type,
    incident_type, title, state_code, declaration_date, incident_begin_date,
    incident_end_date, closeout_date, is_flood_relevant, flood_relevance_reason)
SELECT num, p->>'femaDeclarationString', p->>'declarationType', p->>'incidentType',
       p->>'declarationTitle', p->>'state', declared, began, ended, closed,
       coalesce(fr.reason IN ('incident_type', 'title'), false), fr.reason
  FROM head JOIN dates USING (num)
  LEFT JOIN core.ref_incident_type r ON r.incident_type = p->>'incidentType'
 CROSS JOIN LATERAL (SELECT CASE
           WHEN p->>'declarationType' NOT IN ('DR', 'EM') THEN NULL
           WHEN r.is_flood_relevant THEN 'incident_type'
           WHEN p->>'declarationTitle' ~* ('\m(flood(s|ing)?|mudslides?|mudflows?|debris flows?'
                                           '|landslides?|storm surge|levees?|dam (break|failure)'
                                           '|tsunami|tidal|seismic (sea )?waves?|ice jams?'
                                           '|snow ?melt|coastal storms?|typhoons?|hurricanes?'
                                           '|tropical storms?)\M') THEN 'title'
       END AS included) inc
 CROSS JOIN LATERAL (SELECT CASE
           WHEN inc.included IS NOT NULL AND p->>'declarationTitle' ~* '\mevacuat'
                THEN 'excluded_title'
           ELSE inc.included
       END AS reason) fr
ON CONFLICT (disaster_number) DO UPDATE SET
    declaration_string = excluded.declaration_string, declaration_type = excluded.declaration_type,
    incident_type = excluded.incident_type, title = excluded.title,
    state_code = excluded.state_code, declaration_date = excluded.declaration_date,
    incident_begin_date = excluded.incident_begin_date,
    incident_end_date = excluded.incident_end_date, closeout_date = excluded.closeout_date,
    is_flood_relevant = excluded.is_flood_relevant,
    flood_relevance_reason = excluded.flood_relevance_reason
WHERE (t.declaration_string, t.declaration_type, t.incident_type, t.title, t.state_code,
       t.declaration_date, t.incident_begin_date, t.incident_end_date, t.closeout_date,
       t.is_flood_relevant, t.flood_relevance_reason)
   IS DISTINCT FROM
      (excluded.declaration_string, excluded.declaration_type, excluded.incident_type,
       excluded.title, excluded.state_code, excluded.declaration_date,
       excluded.incident_begin_date, excluded.incident_end_date, excluded.closeout_date,
       excluded.is_flood_relevant, excluded.flood_relevance_reason);
