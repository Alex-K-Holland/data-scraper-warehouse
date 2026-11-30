"""Post-deploy verification of V006 (fct_nfip_claim.match_status + website marts) against
production, read-only.

Run after V006 is applied and a transform has refreshed the MVs, as analyst_ro:

    DW_VERIFY_DSN="host=... dbname=dw user=analyst_ro sslmode=require" \
        pytest tests/test_marts_prod.py

Skipped when DW_VERIFY_DSN is unset. The pinned numbers are the 2026-11-30 snapshot (vault:
"Headline - Payouts Outside Declared Flood Disasters"); update them, or skip those tests, after a
data reload changes the facts. The reconciliation and privilege tests hold for any snapshot.
"""
from __future__ import annotations

import os
from decimal import Decimal
from pathlib import Path

import psycopg
import pytest

DSN = os.environ.get("DW_VERIFY_DSN")
pytestmark = pytest.mark.skipif(not DSN, reason="DW_VERIFY_DSN not set")

HEADLINE = Path(__file__).parents[1] / "analytics" / "headline"
HEADLINE_SQL = (HEADLINE / "01_outside_declared_by_state_period.sql").read_text()
MVS = ("mv_county_year_flood", "mv_disaster_county_claims", "mv_outside_state_period",
       "mv_undeclared_flood_events")


@pytest.fixture(scope="module")
def conn():
    with psycopg.connect(DSN) as c:
        c.read_only = True
        c.execute("SET work_mem = '256MB'")
        yield c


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


def one(conn, sql):
    return conn.execute(sql).fetchone()


# -- 2026-11-30 snapshot ----------------------------------------------------------------------

def test_facts_snapshot_2026_11_30(conn):
    assert one(conn, "SELECT count(*), sum(total_paid), count(disaster_key)"
                     " FROM core.fct_nfip_claim") == \
        (2_731_064, Decimal("89990038937.60"), 1_811_510)


def test_headline_upper_and_lower_snapshot_2026_11_30(conn):
    assert one(conn, "SELECT claims, outside_state_declared + outside_undeclared,"
                     " outside_state_declared, pct_outside_upper_claims, pct_outside_upper_paid,"
                     " pct_outside_lower_claims, pct_outside_lower_paid"
                     " FROM mart.mv_outside_state_period WHERE state = 'ALL' AND period = 'ALL'"
                     ) == (2_318_304, 547_745, 71_767, Decimal("23.8"), Decimal("7.8"),
                           Decimal("20.7"), Decimal("6.8"))


# -- any snapshot ------------------------------------------------------------------------------

def test_match_status_sums_and_agrees_with_disaster_key(conn):
    n, statuses, bad = one(conn, """
        SELECT count(*), count(*) FILTER (WHERE match_status IN ('matched',
                   'outside_state_declared', 'outside_undeclared', 'no_county')),
               count(*) FILTER (WHERE (match_status = 'matched') <> (disaster_key IS NOT NULL)
                                   OR (match_status = 'outside_state_declared')
                                      <> (state_disaster_key IS NOT NULL))
          FROM core.fct_nfip_claim""")
    assert (statuses, bad) == (n, 0)


def test_upper_bound_equals_headline_query(conn):
    mv = conn.execute("""
        SELECT state, period, claims, matched, outside_state_declared + outside_undeclared,
               no_county, pct_outside_upper_claims, pct_outside_upper_paid,
               round((paid_outside_state_declared + paid_outside_undeclared) / 1e6, 1),
               avg_paid_matched,
               round((paid_outside_state_declared + paid_outside_undeclared)
                     / nullif(outside_state_declared + outside_undeclared, 0), 0),
               pct_no_county
          FROM mart.mv_outside_state_period""").fetchall()
    live = conn.execute(HEADLINE_SQL).fetchall()
    assert sorted(zero_outside_as_null(mv), key=lambda r: r[:2]) == \
        sorted(zero_outside_as_null(live), key=lambda r: r[:2])


def test_mvs_reconcile_to_facts(conn):
    (n, paid, matched, matched_paid, osd, ou, no_cty, no_cty_paid, pre, pre_paid,
     osd_1986, ou_1986) = one(conn, """
        SELECT count(*), sum(f.total_paid),
               count(*) FILTER (WHERE f.match_status = 'matched'),
               coalesce(sum(f.total_paid) FILTER (WHERE f.match_status = 'matched'), 0),
               count(*) FILTER (WHERE f.match_status = 'outside_state_declared'),
               count(*) FILTER (WHERE f.match_status = 'outside_undeclared'),
               count(*) FILTER (WHERE l.county_fips = '000'),
               coalesce(sum(f.total_paid) FILTER (WHERE l.county_fips = '000'), 0),
               count(*) FILTER (WHERE dt.year < 1986),
               coalesce(sum(f.total_paid) FILTER (WHERE dt.year < 1986), 0),
               count(*) FILTER (WHERE f.match_status = 'outside_state_declared' AND dt.year >= 1986),
               count(*) FILTER (WHERE f.match_status = 'outside_undeclared' AND dt.year >= 1986)
          FROM core.fct_nfip_claim f
          JOIN core.dim_location l ON l.location_key = f.location_key
          JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key""")
    # mv_outside_state_period: 1986+ only; ALL/ALL + pre-1986 = facts.
    claims, paid_total, mv_osd, mv_ou = one(
        conn, "SELECT claims, paid_total, outside_state_declared, outside_undeclared"
              " FROM mart.mv_outside_state_period WHERE state = 'ALL' AND period = 'ALL'")
    assert (claims + pre, paid_total + pre_paid, mv_osd, mv_ou) == (n, paid, osd_1986, ou_1986)
    # Every state x period cell sums to the ALL/ALL row.
    assert one(conn, "SELECT sum(claims), sum(paid_total) FROM mart.mv_outside_state_period"
                     " WHERE state <> 'ALL' AND period <> 'ALL'") == (claims, paid_total)
    # mv_county_year_flood: all years, county '000' excluded.
    c = one(conn, "SELECT sum(claims), sum(paid_total), sum(matched), sum(outside_state_declared),"
                  " sum(outside_undeclared), sum(paid_matched) + sum(paid_outside_state_declared)"
                  " + sum(paid_outside_undeclared) FROM mart.mv_county_year_flood")
    assert (c[0] + no_cty, c[1] + no_cty_paid, c[2], c[3], c[4], c[5]) == \
        (n, paid, matched, osd, ou, c[1])
    # mv_disaster_county_claims: matched claims only.
    assert one(conn, "SELECT sum(claims), sum(paid) FROM mart.mv_disaster_county_claims") == \
        (matched, matched_paid)
    # mv_undeclared_flood_events: outside groups of >= 10, never more than the outside claims.
    ev = one(conn, "SELECT count(*) FILTER (WHERE match_status NOT IN"
                   " ('outside_state_declared', 'outside_undeclared') OR claims < 10"
                   " OR ((match_status = 'outside_state_declared')"
                   "     <> (state_disaster_number IS NOT NULL))),"
                   " sum(claims) FROM mart.mv_undeclared_flood_events")
    assert ev[0] == 0 and ev[1] <= osd + ou


def test_analyst_ro_reads_every_mart_object_and_etl_can_refresh(conn):
    names = [r[0] for r in conn.execute(
        "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace"
        " WHERE n.nspname = 'mart' AND c.relkind IN ('r', 'v', 'm')").fetchall()]
    assert set(MVS) <= set(names) and "v_county_year_summary" not in names
    for name in names:
        conn.execute(f"SELECT * FROM mart.{name} LIMIT 1").fetchall()
    for mv in MVS:
        assert one(conn, f"SELECT has_table_privilege('etl_writer', 'mart.{mv}', 'MAINTAIN'),"
                         f" has_table_privilege('etl_writer', 'mart.{mv}', 'SELECT')") == \
            (True, False)
    assert one(conn, "SELECT has_schema_privilege('etl_writer', 'mart', 'USAGE')") == (True,)
