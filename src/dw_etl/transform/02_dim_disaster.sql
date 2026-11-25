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
    incident_end_date, closeout_date)
SELECT num, p->>'femaDeclarationString', p->>'declarationType', p->>'incidentType',
       p->>'declarationTitle', p->>'state', declared, began, ended, closed
  FROM head JOIN dates USING (num)
ON CONFLICT (disaster_number) DO UPDATE SET
    declaration_string = excluded.declaration_string, declaration_type = excluded.declaration_type,
    incident_type = excluded.incident_type, title = excluded.title,
    state_code = excluded.state_code, declaration_date = excluded.declaration_date,
    incident_begin_date = excluded.incident_begin_date,
    incident_end_date = excluded.incident_end_date, closeout_date = excluded.closeout_date
WHERE (t.declaration_string, t.declaration_type, t.incident_type, t.title, t.state_code,
       t.declaration_date, t.incident_begin_date, t.incident_end_date, t.closeout_date)
   IS DISTINCT FROM
      (excluded.declaration_string, excluded.declaration_type, excluded.incident_type,
       excluded.title, excluded.state_code, excluded.declaration_date,
       excluded.incident_begin_date, excluded.incident_end_date, excluded.closeout_date);
