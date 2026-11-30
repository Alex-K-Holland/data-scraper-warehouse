"""Post-deploy verification of the V006 website marts against production, read-only.

Run after V006 is applied and a transform has refreshed the MVs, as analyst_ro:

    DW_VERIFY_DSN="host=... dbname=dw user=analyst_ro sslmode=require" \
        pytest tests/test_marts_prod.py

Skipped when DW_VERIFY_DSN is unset. The pinned headline numbers are the 2026-11-30 snapshot
(vault: "Headline - Payouts Outside Declared Flood Disasters"); update them, or skip that test,
after a data reload changes the facts. The reconciliation tests hold for any snapshot.
"""
from __future__ import annotations

import os
from decimal import Decimal
from pathlib import Path

import psycopg
import pytest

DSN = os.environ.get("DW_VERIFY_DSN")
pytestmark = pytest.mark.skipif(not DSN, reason="DW_VERIFY_DSN not set")

HEADLINE_SQL = (Path(__file__).parents[1] / "analytics" / "headline"
                / "01_outside_declared_by_state_period.sql").read_text()


@pytest.fixture(scope="module")
def conn():
    with psycopg.connect(DSN) as c:
        c.read_only = True
        c.execute("SET work_mem = '256MB'")
        yield c


def one(conn, sql):
    return conn.execute(sql).fetchone()


def test_headline_snapshot_2026_11_30(conn):
    assert one(conn, "SELECT claims, pct_outside_claims, pct_outside_paid"
                     " FROM mart.mv_outside_state_period"
                     " WHERE state = 'ALL' AND period = 'ALL'") == \
        (2_318_304, Decimal("23.8"), Decimal("7.8"))


def test_mv_outside_state_period_equals_headline_query(conn):
    cols = ("state, period, claims, matched, outside, no_county, pct_outside_claims, "
            "pct_outside_paid, outside_paid_musd, avg_paid_matched, avg_paid_outside, pct_no_county")
    mv = conn.execute(f"SELECT {cols} FROM mart.mv_outside_state_period").fetchall()
    live = conn.execute(HEADLINE_SQL).fetchall()
    assert sorted(mv, key=lambda r: r[:2]) == sorted(live, key=lambda r: r[:2])


def test_mvs_reconcile_to_facts(conn):
    n, paid, matched, matched_paid, no_cty, no_cty_paid, pre, pre_paid = one(conn, """
        SELECT count(*), sum(f.total_paid),
               count(f.disaster_key), coalesce(sum(f.total_paid) FILTER (WHERE f.disaster_key IS NOT NULL), 0),
               count(*) FILTER (WHERE l.county_fips = '000'),
               coalesce(sum(f.total_paid) FILTER (WHERE l.county_fips = '000'), 0),
               count(*) FILTER (WHERE dt.year < 1986),
               coalesce(sum(f.total_paid) FILTER (WHERE dt.year < 1986), 0)
          FROM core.fct_nfip_claim f
          JOIN core.dim_location l ON l.location_key = f.location_key
          JOIN core.dim_date dt    ON dt.date_key = f.loss_date_key""")
    claims, paid_total = one(conn, "SELECT claims, paid_total FROM mart.mv_outside_state_period"
                                   " WHERE state = 'ALL' AND period = 'ALL'")
    assert (claims + pre, paid_total + pre_paid) == (n, paid)
    claims, paid_total, mv_matched = one(conn, "SELECT sum(claims), sum(paid_total), sum(matched)"
                                               " FROM mart.mv_county_year_flood")
    assert (claims + no_cty, paid_total + no_cty_paid, mv_matched) == (n, paid, matched)
    assert one(conn, "SELECT sum(claims), sum(paid) FROM mart.mv_disaster_county_claims") == \
        (matched, matched_paid)
