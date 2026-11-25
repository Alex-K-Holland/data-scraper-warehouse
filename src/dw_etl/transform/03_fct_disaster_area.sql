DELETE FROM core.fct_disaster_area f
 WHERE NOT EXISTS (SELECT 1 FROM staging.openfema_raw r
                    WHERE r.dataset = 'DisasterDeclarationsSummaries' AND r.source_id = f.source_id);

INSERT INTO core.fct_disaster_area AS t (source_id, disaster_key, location_key,
    declaration_date_key, designated_area, ih_program, ia_program, pa_program, hm_program)
SELECT r.source_id, dd.disaster_key, l.location_key, dt.date_key, r.payload->>'designatedArea',
       (r.payload->>'ihProgramDeclared')::boolean, (r.payload->>'iaProgramDeclared')::boolean,
       (r.payload->>'paProgramDeclared')::boolean, (r.payload->>'hmProgramDeclared')::boolean
  FROM staging.openfema_raw r
  JOIN core.dim_disaster dd ON dd.disaster_number = (r.payload->>'disasterNumber')::int
  JOIN core.dim_location l
    ON l.fips5 = (r.payload->>'fipsStateCode') || (r.payload->>'fipsCountyCode')
  LEFT JOIN core.dim_date dt
    ON dt.full_date = ((r.payload->>'declarationDate')::timestamptz AT TIME ZONE 'UTC')::date
 WHERE r.dataset = 'DisasterDeclarationsSummaries'
ON CONFLICT (source_id) DO UPDATE SET
    disaster_key = excluded.disaster_key, location_key = excluded.location_key,
    declaration_date_key = excluded.declaration_date_key,
    designated_area = excluded.designated_area, ih_program = excluded.ih_program,
    ia_program = excluded.ia_program, pa_program = excluded.pa_program,
    hm_program = excluded.hm_program
WHERE (t.disaster_key, t.location_key, t.declaration_date_key, t.designated_area,
       t.ih_program, t.ia_program, t.pa_program, t.hm_program)
   IS DISTINCT FROM
      (excluded.disaster_key, excluded.location_key, excluded.declaration_date_key,
       excluded.designated_area, excluded.ih_program, excluded.ia_program,
       excluded.pa_program, excluded.hm_program);
