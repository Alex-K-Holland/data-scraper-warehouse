"""Integration tests for flood-relevant claim matching (V005, 02/04 transforms).

They need a DISPOSABLE Postgres 17 cluster and a superuser DSN in DW_TEST_ADMIN_DSN, e.g.

    docker run -d --name dw-test-pg -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:17
    DW_TEST_ADMIN_DSN="host=localhost port=55432 user=postgres password=test dbname=postgres" \
        pytest tests/test_flood_matching.py

Each run creates its own scratch database (plus the dw_owner / etl_writer / analyst_ro roles if
missing), applies migrations V001..V005 as in production, loads synthetic OpenFEMA payloads and
runs the real transform as etl_writer. It refuses to run on a cluster that has a `dw` database.
Skipped when DW_TEST_ADMIN_DSN is unset.
"""
from __future__ import annotations

import json
import os
import uuid
from pathlib import Path

import psycopg
import pytest
from psycopg.conninfo import make_conninfo

from dw_etl.transform import run_transforms

ADMIN_DSN = os.environ.get("DW_TEST_ADMIN_DSN")
pytestmark = pytest.mark.skipif(not ADMIN_DSN, reason="DW_TEST_ADMIN_DSN not set")

MIGRATIONS = sorted((Path(__file__).parents[1] / "migrations").glob("V*.sql"))

# What production had before V001 (roles, schemas, default privileges, meta.etl_runs) -- see
# docs/architecture.md -> Database.
BOOTSTRAP = """
CREATE SCHEMA staging AUTHORIZATION dw_owner;
CREATE SCHEMA core    AUTHORIZATION dw_owner;
CREATE SCHEMA mart    AUTHORIZATION dw_owner;
CREATE SCHEMA meta    AUTHORIZATION dw_owner;
GRANT USAGE ON SCHEMA staging, core, meta TO etl_writer;
GRANT USAGE ON SCHEMA core, mart TO analyst_ro;
ALTER DEFAULT PRIVILEGES FOR ROLE dw_owner IN SCHEMA staging, core, meta
      GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO etl_writer;
ALTER DEFAULT PRIVILEGES FOR ROLE dw_owner IN SCHEMA staging, core, meta
      GRANT USAGE, SELECT ON SEQUENCES TO etl_writer;
ALTER DEFAULT PRIVILEGES FOR ROLE dw_owner IN SCHEMA core GRANT SELECT ON TABLES TO analyst_ro;
SET ROLE dw_owner;
CREATE TABLE meta.etl_runs (
    run_id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source      text NOT NULL,
    started_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    status      text NOT NULL DEFAULT 'running'
                CHECK (status IN ('running', 'success', 'failed')),
    rows_loaded bigint,
    params      jsonb,
    error       text
);
RESET ROLE;
"""

FLOOD_TITLE = "SEVERE STORMS, TORNADOES, AND FLOODING"


def decl(num, dtype, itype, title, county, declared, begin, end):
    """One DisasterDeclarationsSummaries record (one designated area) in Florida (state 12)."""
    return {
        "id": f"decl-{num}-{county}", "disasterNumber": num,
        "femaDeclarationString": f"{dtype}-{num}-FL", "declarationType": dtype,
        "incidentType": itype, "declarationTitle": title, "state": "FL",
        "declarationDate": f"{declared}T00:00:00.000Z",
        "incidentBeginDate": f"{begin}T00:00:00.000Z",
        "incidentEndDate": f"{end}T00:00:00.000Z" if end else None,
        "disasterCloseoutDate": None, "lastRefresh": "2026-11-30T00:00:00.000Z",
        "fipsStateCode": "12", "fipsCountyCode": county, "designatedArea": f"County {county}",
        "ihProgramDeclared": False, "iaProgramDeclared": False,
        "paProgramDeclared": True, "hmProgramDeclared": False,
    }


def claim(cid, county, loss):
    return {"id": cid, "countyCode": f"12{county}", "state": "FL",
            "dateOfLoss": f"{loss}T00:00:00.000Z", "amountPaidOnBuildingClaim": 1000.0}


DECLARATIONS = [
    # (1) county 001: COVID DR declared first, flood DR later; both cover the loss date.
    decl(4486, "DR", "Biological", "COVID-19 PANDEMIC", "001", "2020-03-25", "2020-01-20",
         "2023-05-11"),
    decl(4500, "DR", "Flood", "FLOODING", "001", "2020-06-01", "2020-05-15", "2020-05-20"),
    # (2) county 003: Tornado DR that qualifies by title only.
    decl(4501, "DR", "Tornado", FLOOD_TITLE, "003", "2020-06-01", "2020-05-15", "2020-05-20"),
    # county 005: "DAMAGE" must not match the "dam (break|failure)" term.
    decl(4502, "DR", "Tornado", "TORNADO DAMAGE", "005", "2020-06-01", "2020-05-15",
         "2020-05-20"),
    # (3) county 007: FM fire, even with a flood word in the title.
    decl(5300, "FM", "Fire", "WILDFIRE AND FLOODING", "007", "2020-06-01", "2020-05-15",
         "2020-05-20"),
    # county 009: no end date -> window is begin + 30 days, inclusive.
    decl(4503, "EM", "Hurricane", "HURRICANE X", "009", "2020-06-01", "2020-05-15", None),
    # county 013: "SEISMIC SEA WAVE" (a 1964 tsunami title) qualifies, incident type Other.
    decl(4504, "DR", "Other", "SEISMIC SEA WAVE", "013", "2020-06-01", "2020-05-15",
         "2020-05-20"),
    # county 015: plural "levees" qualifies.
    decl(4505, "DR", "Tornado", "TORNADOES AND FAILED LEVEES", "015", "2020-06-01",
         "2020-05-15", "2020-05-20"),
]
CLAIMS = [
    claim("c-covid-vs-flood", "001", "2020-05-16"),
    claim("c-title-only", "003", "2020-05-16"),
    claim("c-damage", "005", "2020-05-16"),
    claim("c-fm-fire", "007", "2020-05-16"),
    claim("c-begin-plus-30", "009", "2020-06-14"),   # 2020-05-15 + 30
    claim("c-begin-plus-31", "009", "2020-06-15"),
    claim("c-seismic-sea-wave", "013", "2020-05-16"),
    claim("c-levees", "015", "2020-05-16"),
]


def stage(conn, dataset, records):
    for r in records:
        conn.execute("INSERT INTO staging.openfema_raw (dataset, source_id, record_hash, payload)"
                     " VALUES (%s, %s, md5(%s), %s::jsonb)",
                     (dataset, r["id"], json.dumps(r), json.dumps(r)))


@pytest.fixture(scope="module")
def db():
    with psycopg.connect(ADMIN_DSN, autocommit=True) as admin:
        if not admin.execute("SELECT rolsuper FROM pg_roles WHERE rolname = current_user"
                             ).fetchone()[0]:
            pytest.skip("DW_TEST_ADMIN_DSN must be a superuser on a disposable cluster")
        if admin.execute("SELECT 1 FROM pg_database WHERE datname = 'dw'").fetchone():
            pytest.fail("refusing to run: this cluster has a 'dw' database")
        for role, login in (("dw_owner", "NOLOGIN"), ("etl_writer", "LOGIN"),
                            ("analyst_ro", "LOGIN")):
            if not admin.execute("SELECT 1 FROM pg_roles WHERE rolname = %s",
                                 (role,)).fetchone():
                admin.execute(f"CREATE ROLE {role} {login}")
        name = f"dw_flood_test_{uuid.uuid4().hex[:8]}"
        admin.execute(f"CREATE DATABASE {name}")
    dsn = make_conninfo(ADMIN_DSN, dbname=name)
    try:
        with psycopg.connect(dsn) as conn:
            conn.execute(BOOTSTRAP)
            for m in MIGRATIONS:
                conn.execute(m.read_text())
                conn.execute("RESET ROLE")
            conn.commit()
            stage(conn, "DisasterDeclarationsSummaries", DECLARATIONS)
            stage(conn, "NfipClaims", CLAIMS)
            conn.commit()
        with psycopg.connect(dsn) as etl:
            etl.execute("SET ROLE etl_writer")
            etl.commit()
            assert run_transforms(etl, force=True) == "success"
        yield dsn
    finally:
        with psycopg.connect(ADMIN_DSN, autocommit=True) as admin:
            admin.execute(f"DROP DATABASE IF EXISTS {name} WITH (FORCE)")


def matched(dsn, source_id):
    with psycopg.connect(dsn) as conn:
        return conn.execute(
            "SELECT d.disaster_number FROM core.fct_nfip_claim f"
            " LEFT JOIN core.dim_disaster d USING (disaster_key) WHERE f.source_id = %s",
            (source_id,)).fetchone()[0]


def relevance(dsn, num):
    with psycopg.connect(dsn) as conn:
        return conn.execute("SELECT is_flood_relevant, flood_relevance_reason"
                            " FROM core.dim_disaster WHERE disaster_number = %s",
                            (num,)).fetchone()


def test_flood_dr_wins_over_earlier_covid_dr(db):
    # Without the filter the COVID DR (DR, declared earlier) would win the tiebreak.
    assert relevance(db, 4486) == (False, None)
    assert relevance(db, 4500) == (True, "incident_type")
    assert matched(db, "c-covid-vs-flood") == 4500


def test_title_only_declaration_matches(db):
    assert relevance(db, 4501) == (True, "title")
    assert matched(db, "c-title-only") == 4501


@pytest.mark.parametrize("num,claim_id", [(4504, "c-seismic-sea-wave"), (4505, "c-levees")])
def test_extended_title_terms_match(db, num, claim_id):
    assert relevance(db, num) == (True, "title")
    assert matched(db, claim_id) == num


def test_dam_does_not_match_damage(db):
    assert relevance(db, 4502) == (False, None)
    assert matched(db, "c-damage") is None


def test_fm_fire_never_matches(db):
    assert relevance(db, 5300) == (False, None)
    assert matched(db, "c-fm-fire") is None


def test_missing_end_date_window_is_begin_plus_30_inclusive(db):
    assert relevance(db, 4503) == (True, "incident_type")
    assert matched(db, "c-begin-plus-30") == 4503
    assert matched(db, "c-begin-plus-31") is None


def test_unknown_incident_type_fails_loudly(db):
    with psycopg.connect(db) as conn:
        stage(conn, "DisasterDeclarationsSummaries",
              [decl(4999, "DR", "Meteor Strike", "METEOR STRIKE AND FLOODING", "011",
                    "2020-06-01", "2020-05-15", "2020-05-20")])
        conn.commit()
    try:
        with psycopg.connect(db) as etl:
            etl.execute("SET ROLE etl_writer")
            etl.commit()
            with pytest.raises(psycopg.errors.RaiseException, match="Meteor Strike"):
                run_transforms(etl, force=True)
        with psycopg.connect(db) as conn:
            assert conn.execute("SELECT status, error FROM meta.etl_runs"
                                " ORDER BY run_id DESC LIMIT 1").fetchone()[0] == "failed"
            # 02 rolled back: the declaration was not loaded and earlier matches are intact.
            assert conn.execute("SELECT count(*) FROM core.dim_disaster"
                                " WHERE disaster_number = 4999").fetchone()[0] == 0
        assert matched(db, "c-covid-vs-flood") == 4500
    finally:
        with psycopg.connect(db) as conn:
            conn.execute("DELETE FROM staging.openfema_raw WHERE source_id LIKE 'decl-4999-%'")
