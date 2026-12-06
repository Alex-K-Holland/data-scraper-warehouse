"""Integration tests for flood-relevant claim matching (V005, 02/04 transforms) and the website
marts (V006 materialized views, refreshed by the transform's last step).

They need a DISPOSABLE Postgres 17 cluster and a superuser DSN in DW_TEST_ADMIN_DSN, e.g.

    docker run -d --name dw-test-pg -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:17
    DW_TEST_ADMIN_DSN="host=localhost port=55432 user=postgres password=test dbname=postgres" \
        pytest tests/test_flood_matching.py

Each run creates its own scratch database (plus the dw_owner / etl_writer / analyst_ro roles if
missing), applies every migration (V001..) as in production, loads synthetic OpenFEMA payloads and
runs the real transform as etl_writer. It refuses to run on a cluster that has a `dw` database.
Skipped when DW_TEST_ADMIN_DSN is unset.
"""
from __future__ import annotations

import json
import os
import uuid
from decimal import Decimal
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
    # V007: Katrina. The DR designates county 021; the host-state evacuation EM (typed Hurricane)
    # designates county 019 and must never match or act as the state declaration.
    decl(1602, "DR", "Hurricane", "HURRICANE KATRINA", "021", "2005-08-28", "2005-08-24",
         "2005-09-05"),
    decl(3220, "EM", "Hurricane", "HURRICANE KATRINA EVACUATION", "019", "2005-09-05",
         "2005-08-29", "2005-10-01"),
    # V007: designation gap. County 025 (>= 1,000 claims) is first designated in 2000, so
    # 1978-01-01 .. 2000-06-01 is a gap (Orleans 1978-1998 style).
    decl(1306, "DR", "Flood", "FLOODING", "025", "2000-06-01", "2000-05-20", "2000-05-25"),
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
    # Website marts: an undeclared event (10 outside claims, 6 days after 4503's window ends),
    # a claim with no county, and a pre-1986 claim (outside the headline periods).
    *[claim(f"c-event-{i}", "009", "2020-06-20") for i in range(10)],
    {**claim("c-statewide", "001", "2020-05-16"), "countyCode": None},
    claim("c-pre-1986", "001", "1985-07-01"),
    # Year rollover (V009): a 2027 loss with no declaration -> outside_undeclared, filed under the
    # 2020s like 2020-26 (there is no "2020-26" period any more).
    claim("c-2027", "009", "2027-02-01"),
    # Designation gap (Orleans 1995 style): county 017 is in no declaration, but FL flood DRs
    # are active on the loss date -> outside_state_declared, state declaration 4500 (DR, then
    # earliest declared, then number; the earlier COVID DR is not flood-relevant).
    *[claim(f"c-orleans-{i}", "017", "2020-05-16") for i in range(10)],
    # Previously matched to the evacuation EM (only declaration designating 019); the Katrina DR
    # is active in FL -> outside_state_declared via 1602.
    claim("c-evac-katrina", "019", "2005-08-30"),
    # Only the evacuation EM is active in FL on this date -> outside_undeclared.
    claim("c-evac-only", "023", "2005-09-20"),
    # 1,000 outside claims inside county 025's designation gap (Orleans 1990-05-13 style).
    *[claim(f"c-gap-{i}", "025", "1990-05-13") for i in range(1000)],
]
HEADLINE_SQL = (Path(__file__).parents[1] / "analytics" / "headline"
                / "01_outside_declared_by_state_period.sql").read_text()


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


def status(dsn, source_id):
    with psycopg.connect(dsn) as conn:
        return conn.execute(
            "SELECT f.match_status, d.disaster_number FROM core.fct_nfip_claim f"
            " LEFT JOIN core.dim_disaster d ON d.disaster_key = f.state_disaster_key"
            " WHERE f.source_id = %s", (source_id,)).fetchone()


def test_designation_gap_is_outside_state_declared(db):
    # County 017 is in no declaration; FL flood DRs 4500/4501/4504/4505 and EM 4503 cover the
    # date; 4500 wins the tiebreak (the earlier-declared COVID DR is not flood-relevant).
    assert status(db, "c-orleans-0") == ("outside_state_declared", 4500)
    # Designated county, but only for a non-flood declaration: same state check.
    assert status(db, "c-damage") == ("outside_state_declared", 4500)


def test_no_state_declaration_is_outside_undeclared(db):
    assert status(db, "c-begin-plus-31") == ("outside_undeclared", None)  # day after EM window
    assert status(db, "c-pre-1986") == ("outside_undeclared", None)


def test_match_status_of_matched_and_no_county(db):
    assert status(db, "c-covid-vs-flood") == ("matched", None)
    assert status(db, "c-statewide") == ("no_county", None)


def test_match_status_counts_sum_to_rows_and_matched_unchanged(db):
    (n, nm, by_status), = rows(
        db, "SELECT count(*), count(disaster_key),"
            " (SELECT jsonb_object_agg(match_status, n) FROM (SELECT match_status, count(*) n"
            "   FROM core.fct_nfip_claim GROUP BY 1) s) FROM core.fct_nfip_claim")
    assert sum(by_status.values()) == n == len(CLAIMS)
    assert by_status == {"matched": nm, "no_county": 1, "outside_state_declared": 13,
                         "outside_undeclared": 1014}  # incl. c-2027
    assert nm == 5


def test_v006_backfill_agrees_with_transform(db):
    # V006 backfills match_status on existing rows with its own UPDATE (the migration runs on
    # empty tables here); re-running it on transformed data must change nothing.
    v006 = next(m for m in MIGRATIONS if m.name.startswith("V006")).read_text()
    start = v006.index("WITH c AS (\n    SELECT f.claim_key")
    backfill = v006[start:v006.index(" WHERE f.claim_key = c.claim_key;", start)] + \
        " WHERE f.claim_key = c.claim_key"
    snapshot = ("SELECT claim_key, match_status, state_disaster_key FROM core.fct_nfip_claim"
                " ORDER BY claim_key")
    with psycopg.connect(db) as conn:
        before = conn.execute(snapshot).fetchall()
        assert conn.execute(backfill).rowcount == len(before)
        assert conn.execute(snapshot).fetchall() == before
        conn.rollback()


# ---------------------------------------------------------------------------------------------
# Website marts (V006)

def zero_outside_as_null(rows):
    """Cells with no outside claims: the headline query gives NULL outside $ (a sum over no rows)
    where the MV gives 0 (decided 2026-11-30: 0% is the right share when nothing is outside).
    Treat the two as equal there; every other value must match exactly."""
    out = []
    for r in rows:
        r = list(r)
        if r[4] == 0:                       # outside claims
            for i in (7, 8):                # pct_outside_paid, outside_paid_musd
                r[i] = r[i] or None
        out.append(tuple(r))
    return out


def rows(dsn, sql, params=None, role=None):
    with psycopg.connect(dsn) as conn:
        if role:
            conn.execute(f"SET ROLE {role}")
        return conn.execute(sql, params).fetchall()


def test_mv_outside_state_period_upper_equals_headline_query(db):
    # The upper bound (both outside statuses) is the original headline query, row for row.
    mv = rows(db, """
        SELECT state, period, claims, matched, outside_state_declared + outside_undeclared,
               no_county, pct_outside_upper_claims, pct_outside_upper_paid,
               round((paid_outside_state_declared + paid_outside_undeclared) / 1e6, 1),
               avg_paid_matched,
               round((paid_outside_state_declared + paid_outside_undeclared)
                     / nullif(outside_state_declared + outside_undeclared, 0), 0),
               pct_no_county
          FROM mart.mv_outside_state_period""")
    assert sorted(zero_outside_as_null(mv)) == sorted(zero_outside_as_null(rows(db, HEADLINE_SQL)))


def test_mv_outside_state_period_split_and_reconciles(db):
    (all_claims, all_paid, small), = rows(
        db, "SELECT claims, paid_total, is_small_cell FROM mart.mv_outside_state_period"
            " WHERE state = 'ALL' AND period = 'ALL'")
    (pre_claims, pre_paid), = rows(
        db, "SELECT count(*), coalesce(sum(total_paid), 0) FROM core.fct_nfip_claim f"
            " JOIN core.dim_date dt ON dt.date_key = f.loss_date_key WHERE dt.year < 1986")
    (n, paid), = rows(db, "SELECT count(*), sum(total_paid) FROM core.fct_nfip_claim")
    assert pre_claims == 1 and (all_claims + pre_claims, all_paid + pre_paid) == (n, paid)
    assert not small  # 1,000+ claims (the designation-gap claims)
    assert rows(db, "SELECT is_small_cell FROM mart.mv_outside_state_period"
                    " WHERE state = 'FL' AND period = '2020s'") == [(True,)]
    # 2020s: matched 5; state-declared: c-damage, c-fm-fire, 10 x c-orleans; undeclared:
    # c-begin-plus-31 + 10 x c-event + c-2027; no_county: c-statewide.
    assert rows(db, "SELECT matched, outside_state_declared, outside_undeclared, no_county,"
                    " pct_outside_upper_claims, pct_outside_lower_claims,"
                    " paid_outside_state_declared, paid_outside_undeclared"
                    " FROM mart.mv_outside_state_period WHERE state = 'FL' AND period = '2020s'"
                    ) == [(5, 12, 12, 1, Decimal("82.8"), Decimal("41.4"), 12000, 12000)]


def test_periods_are_decades_and_a_2027_loss_is_in_the_2020s(db):
    """V009: '1986-89', then one period per decade; no fixed '2020-26' label."""
    assert [r[0] for r in rows(db, "SELECT DISTINCT period FROM mart.mv_outside_state_period"
                                   " ORDER BY 1")] == ["1990s", "2000s", "2020s", "ALL"]
    assert rows(db, "SELECT match_status FROM core.fct_nfip_claim WHERE source_id = 'c-2027'"
                ) == [("outside_undeclared",)]
    assert rows(db, "SELECT claims, outside_undeclared FROM mart.mv_county_year_flood"
                    " WHERE fips5 = '12009' AND year = 2027") == [(1, 1)]


def test_mv_county_year_flood_reconciles(db):
    (claims, matched, osd, ou, paid, pm, posd, pou), = rows(
        db, "SELECT sum(claims), sum(matched), sum(outside_state_declared),"
            " sum(outside_undeclared), sum(paid_total), sum(paid_matched),"
            " sum(paid_outside_state_declared), sum(paid_outside_undeclared)"
            " FROM mart.mv_county_year_flood")
    (n, nm, total, no_county_n, no_county_paid), = rows(
        db, "SELECT count(*), count(disaster_key), sum(total_paid),"
            " count(*) FILTER (WHERE l.county_fips = '000'),"
            " coalesce(sum(total_paid) FILTER (WHERE l.county_fips = '000'), 0)"
            " FROM core.fct_nfip_claim f JOIN core.dim_location l USING (location_key)")
    assert no_county_n == 1
    assert (claims + no_county_n, paid + no_county_paid) == (n, total)
    assert (matched, matched + osd + ou, pm + posd + pou) == (nm, claims, paid)
    flood_decls = dict(rows(db, "SELECT fips5, flood_declarations FROM mart.mv_county_year_flood"
                                " WHERE year = 2020"))
    # 001: flood DR only (COVID DR not counted); 003: title-only; 005: tornado damage, not flood.
    assert (flood_decls["12001"], flood_decls["12003"], flood_decls["12005"]) == (1, 1, 0)
    assert rows(db, "SELECT is_reliable_period, claims, outside_state_declared, outside_undeclared"
                    " FROM mart.mv_county_year_flood WHERE fips5 = '12001' AND year = 1985"
                    ) == [(False, 1, 0, 1)]
    assert rows(db, "SELECT outside_state_declared, outside_undeclared"
                    " FROM mart.mv_county_year_flood WHERE fips5 = '12017' AND year = 2020"
                    ) == [(10, 0)]


def test_mv_disaster_county_claims_reconciles(db):
    (claims, paid), = rows(db, "SELECT sum(claims), sum(paid) FROM mart.mv_disaster_county_claims")
    assert (claims, paid) == rows(db, "SELECT count(*), sum(total_paid) FROM core.fct_nfip_claim"
                                      " WHERE disaster_key IS NOT NULL")[0]
    assert rows(db, "SELECT claims FROM mart.mv_disaster_county_claims"
                    " WHERE disaster_number = 4500 AND fips5 = '12001'") == [(1,)]


def test_mv_undeclared_flood_events(db):
    assert rows(db, "SELECT fips5, loss_date::text, match_status, claims, paid,"
                    " state_disaster_number, nearest_disaster_number, gap_days, is_reliable_period,"
                    " in_designation_gap FROM mart.mv_undeclared_flood_events ORDER BY fips5") == [
        ("12009", "2020-06-20", "outside_undeclared", 10, 10000, None, 4503, 6, True, False),
        ("12017", "2020-05-16", "outside_state_declared", 10, 10000, 4500, None, None, True,
         False),
        ("12025", "1990-05-13", "outside_undeclared", 1000, 1000000, None, 1306, 3660, True,
         True)]


# ---------------------------------------------------------------------------------------------
# V007: evacuation exclusion, designation gaps

def test_evacuation_em_is_excluded_and_never_matches(db):
    assert relevance(db, 3220) == (False, "excluded_title")
    assert relevance(db, 1602) == (True, "incident_type")
    assert rows(db, "SELECT count(*) FROM core.fct_nfip_claim f JOIN core.dim_disaster d"
                    " ON d.disaster_key IN (f.disaster_key, f.state_disaster_key)"
                    " WHERE d.disaster_number = 3220") == [(0,)]


def test_claim_in_evacuation_only_county_falls_back_to_state_dr(db):
    assert status(db, "c-evac-katrina") == ("outside_state_declared", 1602)


def test_evacuation_em_is_not_a_state_declaration(db):
    assert status(db, "c-evac-only") == ("outside_undeclared", None)


def test_designation_gap_view_and_flags(db):
    assert rows(db, "SELECT fips5, gap_start::text, gap_end::text, claims_all_years"
                    " FROM mart.v_designation_gaps WHERE NOT open_ended", role="analyst_ro") == \
        [("12025", "1978-01-01", "2000-06-01", 1000)]
    flags = dict(rows(db, "SELECT fips5 || ':' || year, in_designation_gap"
                          " FROM mart.mv_county_year_flood"))
    assert (flags["12025:1990"], flags["12001:2020"], flags["12009:2020"]) == (True, False, False)


def test_v_disaster_claims_has_flood_columns(db):
    assert rows(db, "SELECT claims, is_flood_relevant, flood_relevance_reason,"
                    " incident_begin_date::text, incident_end_date::text"
                    " FROM mart.v_disaster_claims WHERE disaster_number = 4501") == \
        [(1, True, "title", "2020-05-15", "2020-05-20")]


def test_v_data_freshness_readable_by_analyst_ro(db):
    got = {r[0]: r[1:] for r in rows(
        db, "SELECT dataset, staging_records, core_rows, last_successful_transform IS NOT NULL"
            " FROM mart.v_data_freshness", role="analyst_ro")}
    assert got == {"DisasterDeclarationsSummaries": (len(DECLARATIONS), len(DECLARATIONS), True),
                   "NfipClaims": (len(CLAIMS), len(CLAIMS), True)}


def test_analyst_ro_reads_every_mart_object(db):
    names = [r[0] for r in rows(db, "SELECT c.relname FROM pg_class c JOIN pg_namespace n"
                                    " ON n.oid = c.relnamespace WHERE n.nspname = 'mart'"
                                    " AND c.relkind IN ('r', 'v', 'm')")]
    assert "v_county_year_summary" not in names and len(names) == 8
    for name in names:
        rows(db, f"SELECT * FROM mart.{name} LIMIT 1", role="analyst_ro")


def test_refresh_is_logged_in_transform_run(db):
    (params,), = rows(db, "SELECT params FROM meta.etl_runs WHERE source = 'transform'"
                          " AND status = 'success' ORDER BY run_id DESC LIMIT 1")
    assert set(params["mart_refresh_s"]) == {
        "mart.mv_county_year_flood", "mart.mv_disaster_county_claims",
        "mart.mv_outside_state_period", "mart.mv_undeclared_flood_events"}
