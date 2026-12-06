# ruff: noqa: C408  (keyword dict() keeps the synthetic rows readable as column=value)
"""dw-etl export: serialization, schemas, reconciliation, headline tolerance, destinations,
prune, TS types.

The integration test reads the real warehouse (read-only) and writes to a temp dir:

    DW_EXPORT_TEST_DSN="host=... dbname=dw user=analyst_ro sslmode=require" \
        pytest tests/test_export.py

It is skipped when DW_EXPORT_TEST_DSN is unset. Everything else runs offline (S3 via moto).
"""
from __future__ import annotations

import copy
import json
import os
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

import pytest

from dw_etl import export
from dw_etl.export import ValidationError, make_run_id, prepare, run_export, validate
from dw_etl.export.build import (
    Snapshot,
    build_county_periods,
    build_declaration_lag,
    build_run_files,
    convert,
    dumps,
    schema_for,
)
from dw_etl.export.dest import (
    CACHE_MANIFEST,
    CACHE_RUN,
    LocalDest,
    S3Dest,
    parse_dest,
    select_prune,
)
from dw_etl.export.gen_ts import generate
from dw_etl.export.reconcile import ReconciliationError, reconcile
from dw_etl.export.tolerance import TOLERANCE, HeadlineChangeError, compare, national_figures

ROOT = Path(__file__).parents[1]
T0 = datetime(2026, 12, 1, 12, 0, 0, tzinfo=UTC)


# ---------------------------------------------------------------------------- synthetic data
def _pct(n, d):
    return (Decimal(100) * n / d).quantize(Decimal("0.1"), ROUND_HALF_UP) if d else None


def _avg(p, n):
    return (p / n).quantize(Decimal(1), ROUND_HALF_UP) if n else None


def hl(state, period, m, o1, o2, nc, pm, p1, p2, pnc):
    pm, p1, p2, pnc = map(Decimal, (pm, p1, p2, pnc))
    claims = m + o1 + o2 + nc
    return dict(state=state, period=period, claims=claims, matched=m, outside_state_declared=o1,
                outside_undeclared=o2, no_county=nc,
                pct_outside_upper_claims=_pct(o1 + o2, m + o1 + o2),
                pct_outside_lower_claims=_pct(o2, m + o1 + o2),
                pct_outside_upper_paid=_pct(p1 + p2, pm + p1 + p2),
                pct_outside_lower_paid=_pct(p2, pm + p1 + p2),
                pct_no_county=_pct(nc, claims), is_small_cell=claims < 100,
                paid_total=pm + p1 + p2 + pnc, paid_matched=pm, paid_outside_state_declared=p1,
                paid_outside_undeclared=p2, paid_no_county=pnc, avg_paid_matched=_avg(pm, m),
                avg_paid_outside_state_declared=_avg(p1, o1),
                avg_paid_outside_undeclared=_avg(p2, o2))


def cy(fips, year, m, o1, o2, pm, p1, p2, decl=0, gap=False):
    pm, p1, p2 = map(Decimal, (pm, p1, p2))
    return dict(fips5=fips, year=year, is_reliable_period=year >= 1986, in_designation_gap=gap,
                claims=m + o1 + o2, matched=m, outside_state_declared=o1, outside_undeclared=o2,
                paid_total=pm + p1 + p2, paid_matched=pm, paid_outside_state_declared=p1,
                paid_outside_undeclared=p2, flood_declarations=decl)


def synthetic() -> Snapshot:
    headline = [hl("TX", "1990s", 100, 10, 30, 2, "100000.25", "5000.50", "9000.49", "10.00"),
                hl("TX", "ALL", 100, 10, 30, 2, "100000.25", "5000.50", "9000.49", "10.00"),
                hl("LA", "1990s", 50, 5, 20, 1, "60000.75", "1000.00", "4000.40", "0.00"),
                hl("LA", "ALL", 50, 5, 20, 1, "60000.75", "1000.00", "4000.40", "0.00")]
    headline = [hl("ALL", "1990s", 150, 15, 50, 3, "160001.00", "6000.50", "13000.89", "10.00"),
                hl("ALL", "ALL", 150, 15, 50, 3, "160001.00", "6000.50", "13000.89", "10.00"),
                *headline]
    county_year = [cy("48001", 1980, 0, 1, 2, "0", "10.40", "20.40"),
                   cy("48001", 1995, 5, 1, 2, "500.50", "10.49", "20.51", decl=1),
                   cy("22071", 1995, 3, 0, 4, "300.00", "0", "40.00", decl=1, gap=True)]
    counties = [dict(fips5="22051", county_name="Jefferson", state_code="LA", variants=1),
                dict(fips5="22071", county_name="Orleans", state_code="LA", variants=1),
                dict(fips5="48001", county_name="Anderson", state_code="TX", variants=1)]
    disasters = [dict(disaster_number=1049, declaration_string="DR-1049-LA", declaration_type="DR",
                      incident_type="Flood", title="SEVERE STORMS AND FLOODING", state_code="LA",
                      declaration_date=date(1995, 5, 10), incident_begin_date=date(1995, 5, 8),
                      incident_end_date=date(1995, 5, 12), claims=5,
                      total_paid=Decimal("700.50"), flood_relevance_reason="incident_type"),
                 dict(disaster_number=1050, declaration_string="EM-1050-TX", declaration_type="EM",
                      incident_type="Hurricane", title="HURRICANE X", state_code="TX",
                      declaration_date=date(1995, 6, 1), incident_begin_date=date(1995, 6, 1),
                      incident_end_date=None, claims=0, total_paid=Decimal(0),
                      flood_relevance_reason="title")]
    disaster_counties = [dict(disaster_number=1049, fips5="22051", claims=2, paid=Decimal("400.25")),
                         dict(disaster_number=1049, fips5="22071", claims=3, paid=Decimal("300.25"))]
    events = [dict(fips5="48001", loss_date=date(1995, 3, 1), match_status="outside_undeclared",
                   is_reliable_period=True, in_designation_gap=False, claims=12,
                   paid=Decimal("1200.50"), avg_paid=Decimal("100.04"),
                   state_disaster_number=None, state_disaster_title=None,
                   nearest_disaster_number=1050, nearest_title="HURRICANE X", gap_days=92),
              dict(fips5="22071", loss_date=date(1995, 4, 1), match_status="outside_state_declared",
                   is_reliable_period=True, in_designation_gap=True, claims=10,
                   paid=Decimal(900), avg_paid=Decimal(90), state_disaster_number=1049,
                   state_disaster_title="SEVERE STORMS AND FLOODING",
                   nearest_disaster_number=None, nearest_title=None, gap_days=None)]
    freshness = [dict(dataset="NfipClaims", last_successful_ingest=T0, fema_last_refresh=T0,
                      last_successful_transform=datetime(2026, 11, 30, 15, 56, 34, tzinfo=UTC),
                      staging_records=10, core_rows=10)]
    snap = Snapshot(freshness, headline, counties, county_year, disasters, disaster_counties,
                    events)
    snap.totals = totals_of(snap)
    return snap


def totals_of(s: Snapshot) -> dict:
    """What the TOTALS SQL would return for these rows."""
    keys = ["claims", "matched", "outside_state_declared", "outside_undeclared", "paid_total",
            "paid_matched", "paid_outside_state_declared", "paid_outside_undeclared",
            "flood_declarations"]
    years = sorted({r["year"] for r in s.county_year})
    by_year = [(y, sum(1 for r in s.county_year if r["year"] == y),
                *(sum(r[k] for r in s.county_year if r["year"] == y) for k in keys))
               for y in years]
    nums = sorted({r["disaster_number"] for r in s.disaster_counties})
    dc = s.disaster_counties
    return {
        "headline_rows": [(len(s.headline),)],
        "county_year_by_year": by_year,
        "county_year_all": [(len(s.county_year), *(sum(r[k] for r in s.county_year) for k in keys))],
        "disaster_by_number": [(n, sum(1 for r in dc if r["disaster_number"] == n),
                                sum(r["claims"] for r in dc if r["disaster_number"] == n),
                                sum(r["paid"] for r in dc if r["disaster_number"] == n))
                               for n in nums],
        "disaster_all": [(len(dc), sum(r["claims"] for r in dc), sum(r["paid"] for r in dc))],
        "events_all": [(len(s.events), sum(r["claims"] for r in s.events),
                        sum(r["paid"] for r in s.events))],
        "county_period": _period_totals(s, keys),
        "declaration_lag": [_lag_sql(s)],
    }


def _period_totals(s: Snapshot, keys: list[str]) -> list[tuple]:
    """Independent of the builder, like the SQL: all 1986+, 1986-89, each decade with data."""
    decades = sorted({r["year"] // 10 * 10 for r in s.county_year if r["year"] >= 1990})
    spans = {"all_1986_plus": (1986, 9999), "1986-89": (1986, 1989),
             **{f"{d}s": (d, d + 9) for d in decades}}
    out = []
    for period, (y0, y1) in spans.items():
        rs = [r for r in s.county_year if y0 <= r["year"] <= y1]
        if rs:
            out.append((period, len({r["fips5"] for r in rs}), *(sum(r[k] for r in rs) for k in keys),
                        len({r["fips5"] for r in rs if r["in_designation_gap"]})))
    return out


def _lag_sql(s: Snapshot) -> tuple:
    """statistics.quantiles(method='inclusive') == percentile_cont; independent of the builder."""
    import statistics
    latest = max(r["year"] for r in s.county_year)
    lags = [(d["declaration_date"] - d["incident_begin_date"]).days for d in s.disasters
            if d["declaration_type"] == "DR" and latest - 5 <= d["incident_begin_date"].year <= latest - 1]
    if not lags:
        return (0, None, None)
    if len(lags) == 1:
        return (1, float(lags[0]), float(lags[0]))
    q = statistics.quantiles(lags, n=10, method="inclusive")
    return (len(lags), statistics.median(lags), q[8])


@pytest.fixture
def fake_read(monkeypatch):
    """run_export reads this snapshot instead of the database."""
    holder = {"snap": synthetic()}
    monkeypatch.setattr(export, "read_snapshot", lambda conn: holder["snap"])
    return holder


# ---------------------------------------------------------------------------- serialization
def test_convert_money_shares_dates():
    assert convert("paid", Decimal("10.49")) == 10
    assert convert("paid_total", Decimal("10.50")) == 11  # half up, not banker's
    assert convert("avg_paid_matched", Decimal("2.5")) == 3
    assert convert("total_paid", Decimal("0.00")) == 0
    assert convert("pct_outside_upper_claims", Decimal("23.9")) == 23.9
    assert convert("claims", 5) == 5
    assert convert("loss_date", date(1995, 5, 8)) == "1995-05-08"
    assert convert("state", "LA") == "LA"
    assert convert("fips5", "22071") == "22071"
    assert convert("paid", None) is None
    assert convert("x", datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)) == "2026-01-02T03:04:05Z"


def test_dumps_is_compact_utf8_and_rejects_nan():
    assert dumps({"a": [1, "é"]}) == '{"a":[1,"é"]}'.encode()
    with pytest.raises(ValueError):
        dumps({"a": float("nan")})


def test_build_files_layout_and_rows():
    files = build_run_files(synthetic())
    assert set(files) == {"headline.json", "counties.json", "county_year/index.json",
                          "county_year/1980.json", "county_year/1995.json",
                          "county_period/index.json", "county_period/all_1986_plus.json",
                          "county_period/1990s.json", "declaration_lag.json",
                          "disasters/index.json", "disasters/1049.json", "events.json"}
    h = files["headline.json"]
    allall = h["rows"][1]
    assert allall[:3] == ["ALL", "ALL", 218]
    assert allall[h["columns"].index("pct_outside_upper_claims")] == 30.2  # as the MV publishes
    idx = files["county_year/index.json"]
    assert [y["year"] for y in idx["years"]] == [1980, 1995]
    assert idx["metrics"]["claims"] == {"min": 3, "max": 8, "min_reliable": 7, "max_reliable": 8}
    assert files["county_year/1980.json"]["is_reliable_period"] is False
    assert files["counties.json"]["counties"]["22071"] == ["Orleans", "LA"]
    assert files["events.json"]["rows"][0][:3] == ["48001", "1995-03-01", "outside_undeclared"]


def test_county_periods_sum_years_and_flag_any_gap():
    rows = [cy("48001", 1985, 1, 0, 0, "1", "0", "0"),            # before 1986: in no period
            cy("48001", 1995, 5, 1, 2, "0.40", "0.40", "0.40", decl=1),
            cy("48001", 1999, 1, 0, 1, "0.40", "0.40", "0.40", gap=True),
            cy("48001", 2021, 0, 0, 3, "0", "0", "10.25"),
            cy("22071", 2026, 2, 1, 0, "5", "1", "0", decl=2)]
    idx, per = build_county_periods(rows)
    assert list(per) == ["all_1986_plus", "1990s", "2020s"]
    p = per["1990s"]
    c = {k: i for i, k in enumerate(p["columns"])}
    (r,) = p["rows"]
    assert r[c["fips5"]] == "48001" and r[c["in_designation_gap"]] is True
    assert [r[c[k]] for k in ("claims", "matched", "outside_undeclared", "flood_declarations")] == [10, 6, 3, 1]
    assert r[c["paid_matched"]] == 1  # 0.40 + 0.40 summed exactly, then rounded once
    assert (p["first_year"], p["last_year"], p["is_open"]) == (1990, 1999, False)
    a = per["all_1986_plus"]
    assert (a["first_year"], a["last_year"], a["is_open"], len(a["rows"])) == (1986, 2026, True, 2)
    assert (per["2020s"]["first_year"], per["2020s"]["last_year"], per["2020s"]["is_open"]) == (
        2020, 2026, True)
    assert idx["periods"][0] == {"period": "all_1986_plus", "first_year": 1986, "last_year": 2026,
                                 "is_open": True, "rows": 2}
    assert idx["metrics"]["claims"] == {"min": 3, "max": 13}


def test_county_periods_roll_over_with_the_data():
    """A synthetic 2027 claim: still the 2020s (open, to 2027); a 2031 claim opens the 2030s and
    closes the 2020s. No period name is hard-coded."""
    base = [cy("48001", 2021, 0, 0, 3, "0", "0", "10"), cy("48001", 2026, 1, 0, 0, "5", "0", "0")]
    _, per = build_county_periods([*base, cy("22071", 2027, 2, 1, 0, "5", "1", "0")])
    assert list(per) == ["all_1986_plus", "2020s"]
    assert (per["2020s"]["last_year"], per["2020s"]["is_open"]) == (2027, True)
    assert per["all_1986_plus"]["last_year"] == 2027
    _, per = build_county_periods([*base, cy("22071", 2031, 2, 1, 0, "5", "1", "0")])
    assert list(per) == ["all_1986_plus", "2020s", "2030s"]
    assert (per["2020s"]["last_year"], per["2020s"]["is_open"]) == (2026, False)
    assert (per["2030s"]["first_year"], per["2030s"]["last_year"], per["2030s"]["is_open"]) == (
        2030, 2031, True)


def test_periods_module():
    from dw_etl.export import periods as P
    assert [P.period_of(y) for y in (1986, 1989, 1990, 2019, 2020, 2026, 2027, 2030)] == [
        "1986-89", "1986-89", "1990s", "2010s", "2020s", "2020s", "2020s", "2030s"]
    with pytest.raises(ValueError):
        P.period_of(1985)
    assert P.bounds("2020s") == P.bounds("2020-26") == (2020, 2029)
    assert P.ordered(["ALL", "2020s", "1986-89", "2000s", "1990s"]) == [
        "1986-89", "1990s", "2000s", "2020s", "ALL"]
    assert P.periods_through(2027) == ["1986-89", "1990s", "2000s", "2010s", "2020s"]
    assert P.open_period(["1990s", "2020-26", "ALL"]) == "2020s"


def test_headline_periods_and_latest_year_come_from_the_data():
    from dw_etl.export.build import build_headline
    rows = [hl("ALL", p, 10, 1, 1, 0, "1", "1", "1", "0") for p in ("ALL", "2020s", "1990s")]
    h = build_headline(rows, 2027)
    assert (h["periods"], h["latest_loss_year"]) == (["1990s", "2020s", "ALL"], 2027)
    validate("headline", h)
    assert "latest_loss_year" not in build_headline(rows, None)


def _dr(n, begin, declared, kind="DR"):
    return dict(disaster_number=n, declaration_type=kind, incident_begin_date=begin,
                declaration_date=declared)


def test_declaration_lag_median_and_p90_like_percentile_cont():
    d = date
    rows = [_dr(1, d(2021, 1, 1), d(2021, 1, 11)), _dr(2, d(2022, 1, 1), d(2022, 1, 21)),
            _dr(3, d(2023, 1, 1), d(2023, 1, 31)), _dr(4, d(2025, 1, 1), d(2025, 4, 11)),  # 100
            _dr(5, d(2025, 6, 1), d(2025, 6, 2), kind="EM"),       # EMs are not in the basis
            _dr(6, d(2020, 1, 1), d(2020, 12, 1)),                 # before the five years
            _dr(7, d(2026, 1, 1), d(2026, 9, 1))]                  # the open year
    lag = build_declaration_lag(rows, 2026)
    # lags 10, 20, 30, 100: median 25; p90 at rank 2.7 -> 30 + 0.7 * 70 = 79
    assert lag == {"schema_version": 1, "declaration_type": "DR", "first_incident_year": 2021,
                   "last_incident_year": 2025, "declarations": 4, "median_days": 25, "p90_days": 79}
    assert build_declaration_lag([], 2026)["median_days"] is None


def test_run_id_format():
    assert make_run_id(T0, 42) == "20261201T120000Z-e42"
    assert make_run_id(T0, None) == "20261201T120000Z-local"


# ---------------------------------------------------------------------------- schemas
def test_every_built_file_validates():
    for path, payload in build_run_files(synthetic()).items():
        validate(schema_for(path), payload)


@pytest.mark.parametrize("mutate", [
    lambda f: f["headline.json"]["rows"][0].__setitem__(2, "218"),         # count as string
    lambda f: f["headline.json"]["rows"][0].append(1),                       # extra column
    lambda f: f["events.json"]["rows"][0].__setitem__(2, "matched"),         # bad status
    lambda f: f["counties.json"]["counties"].__setitem__("123", ["X", "TX"]),  # bad fips
    lambda f: f["county_year/1995.json"].__setitem__("extra", 1),            # unknown key
    lambda f: f["county_period/1990s.json"].__setitem__("period", "1980s"),  # unknown period
])
def test_schema_rejects_bad_payloads(mutate):
    files = build_run_files(synthetic())
    mutate(files)
    with pytest.raises(ValidationError):
        for path, payload in files.items():
            validate(schema_for(path), payload)


def test_counties_with_two_names_fail():
    s = synthetic()
    s.counties[0]["variants"] = 2
    with pytest.raises(ValueError, match="more than one name"):
        build_run_files(s)


# ---------------------------------------------------------------------------- reconciliation
def _raw(s):
    return {p: dumps(v) for p, v in build_run_files(s).items()}


def test_reconcile_passes_on_consistent_data():
    s = synthetic()
    assert reconcile(_raw(s), s.totals) == []


@pytest.mark.parametrize("tamper, needle", [
    (lambda s: s.totals["county_year_by_year"].__setitem__(
        1, (1995, 2, 99, *s.totals["county_year_by_year"][1][3:])), "county_year/1995.json: claims"),
    (lambda s: s.totals.__setitem__("disaster_all", [(2, 5, Decimal(9999))]), "disaster files total"),
    (lambda s: s.totals.__setitem__("events_all", [(3, 22, Decimal("2100.50"))]), "events"),
    (lambda s: s.disasters[0].__setitem__("claims", 6), "disasters/index.json says 6"),
    (lambda s: s.headline[1].__setitem__("pct_outside_upper_claims", Decimal("30.4")),
     "pct_outside_upper_claims"),
    (lambda s: s.headline[3].__setitem__("claims", 1), "state rows sum"),
    (lambda s: s.counties.pop(0), "fips not in counties.json"),
    (lambda s: s.totals["county_period"].__setitem__(
        0, (*s.totals["county_period"][0][:2], 1, *s.totals["county_period"][0][3:])),
     "county_period/all_1986_plus.json: claims"),
    (lambda s: s.totals.__setitem__("declaration_lag", [(1, 5.0, 9.0)]), "declaration_lag"),
])
def test_reconcile_detects_mismatches(tamper, needle):
    s = synthetic()
    tamper(s)
    errs = reconcile(_raw(s), s.totals)
    assert any(needle in e for e in errs), errs


def test_reconciliation_failure_writes_nothing(tmp_path, fake_read):
    fake_read["snap"].totals["events_all"] = [(2, 23, Decimal("2100.50"))]
    dest = LocalDest(tmp_path / "data")
    with pytest.raises(ReconciliationError):
        run_export(None, dest, now=T0)
    assert not (tmp_path / "data").exists()


# ---------------------------------------------------------------------------- headline tolerance
def _headline_with(rows: list[dict], latest: int | None = 2026) -> bytes:
    """latest=None: a file from before 2026-12-06 (no latest_loss_year)."""
    from dw_etl.export.build import build_headline
    return dumps(build_headline(rows, latest))


def _national(m, o1, o2, pm, p1, p2, period="ALL"):
    """A national row: shares (2 dp) upper = (o1+o2)/(m+o1+o2), lower = o2/(...); same for $."""
    return hl("ALL", period, m, o1, o2, 0, pm, p1, p2, "0")


# 10,000 claims: upper 30.00 %, lower 20.00 % of claims; 10.00 % / 5.00 % of dollars
BASE = dict(m=7000, o1=1000, o2=2000, pm="900000", p1="50000", p2="50000")


def _hl(latest=2026, **over):
    allall = {**BASE, **over.pop("allall", {})}
    rows = [_national(**allall)]
    for period, kw in over.items():
        rows.append(_national(**{**BASE, **kw}, period=period.replace("_", "-")))
    return _headline_with(rows, latest)


def test_tolerance_config_is_one_block():
    assert (TOLERANCE.all_share_pt, TOLERANCE.closed_share_pt, TOLERANCE.open_share_pt) == (
        Decimal("0.5"), Decimal("0.5"), Decimal("2.0"))
    assert TOLERANCE.all_claims_max_drop == Decimal("0.01")


def test_national_figures_recompute_two_dp():
    f = national_figures(_hl())["ALL"]
    assert f == {"claims": 10000, "pct_upper_claims": Decimal("30.00"),
                 "pct_lower_claims": Decimal("20.00"), "pct_upper_paid": Decimal("10.00"),
                 "pct_lower_paid": Decimal("5.00")}


@pytest.mark.parametrize("new", [
    dict(),                                              # identical
    dict(allall=dict(o2=2049)),                          # upper +0.33, lower +0.36 pt
    dict(allall=dict(m=6950)),                           # claims -0.5 %, shares +0.11 pt
])
def test_within_tolerance(new):
    assert compare(_hl(), _hl(**new)) == []


def test_claims_growth_is_fine_but_a_drop_over_1pct_fails():
    base = _hl(allall=dict(m=7000, o1=1000, o2=2000))
    grown = _hl(allall=dict(m=7050, o1=1000, o2=2000))    # +0.5 %, shares move < 0.2 pt
    assert compare(base, grown) == []
    dropped = _hl(allall=dict(m=6890, o1=1000, o2=2000))  # 9,890: -1.1 %, shares move < 0.3 pt
    diff = compare(base, dropped)
    assert [(d["scope"], d["metric"]) for d in diff] == [("ALL/ALL", "claims")]
    assert diff[0]["published"] == 10000 and diff[0]["new"] == 9890


def test_outside_tolerance_all_share():
    diff = compare(_hl(), _hl(allall=dict(o2=2100)))  # lower 20.00 -> 20.79 (+0.79)
    assert [(d["scope"], d["metric"]) for d in diff] == [
        ("ALL/ALL", "pct_upper_claims"), ("ALL/ALL", "pct_lower_claims")]
    low = diff[1]
    assert (low["published"], low["new"], low["limit"]) == (20.0, 20.79, 0.5)
    assert low["delta"] == pytest.approx(0.79)


def test_closed_period_uses_half_a_point():
    base = _hl(**{"1990s": {}})
    assert compare(base, _hl(**{"1990s": dict(o2=2040)})) == []      # lower +0.36
    diff = compare(base, _hl(**{"1990s": dict(o2=2080)}))            # lower +0.71
    assert {(d["scope"], d["metric"]) for d in diff} == {
        ("ALL/1990s", "pct_upper_claims"), ("ALL/1990s", "pct_lower_claims")}
    assert all(d["limit"] == 0.5 for d in diff)


def test_open_period_uses_two_points():
    base = _hl(**{"2020s": {}})
    assert compare(base, _hl(**{"2020s": dict(o2=2200)})) == []      # lower +1.57 pt: allowed
    diff = compare(base, _hl(**{"2020s": dict(o2=2300)}))            # lower +2.33 pt
    assert ("ALL/2020s", "pct_lower_claims") in {(d["scope"], d["metric"]) for d in diff}
    assert all(d["limit"] == 2.0 for d in diff)


def test_a_2027_loss_keeps_the_2020s_open():
    base = _hl(latest=2026, **{"2010s": {}, "2020s": {}})
    new = _hl(latest=2027, **{"2010s": {}, "2020s": dict(o2=2200)})  # +1.57 pt in the open period
    assert compare(base, new) == []


def test_legacy_2020_26_is_compared_as_the_2020s():
    """The first export after V009: the published file (no latest_loss_year) says '2020-26',
    the new one '2020s'. Compared figure by figure, not reported as a missing/new row."""
    old = _hl(latest=None, **{"1990s": {}, "2020_26": {}})
    assert compare(old, _hl(**{"1990s": {}, "2020s": {}})) == []
    diff = compare(old, _hl(**{"1990s": {}, "2020s": dict(o2=2300)}))
    assert {(d["scope"], d["limit"]) for d in diff} == {("ALL/2020s", 2.0)}


def test_new_decade_is_a_change_and_closes_the_previous_one():
    base = _hl(latest=2029, **{"2020s": {}})
    new = _hl(latest=2030, **{"2020s": dict(o2=2040), "2030s": {}})  # 2020s lower +0.36 pt
    diff = compare(base, new)
    assert [(d["scope"], d["metric"], d["new"]) for d in diff] == [("ALL/2030s", "row", "present")]
    diff = compare(base, _hl(latest=2030, **{"2020s": dict(o2=2080), "2030s": {}}))  # +0.71
    assert {(d["scope"], d["limit"]) for d in diff if d["metric"] != "row"} == {("ALL/2020s", 0.5)}


def test_state_rows_are_not_compared():
    base = _headline_with([_national(**BASE), hl("TX", "ALL", 10, 0, 0, 0, "1", "0", "0", "0")])
    new = _headline_with([_national(**BASE), hl("TX", "ALL", 5, 0, 5, 0, "1", "0", "1", "0")])
    assert compare(base, new) == []


def test_missing_period_row_is_a_change():
    diff = compare(_hl(**{"1990s": {}}), _hl())
    assert diff == [{"scope": "ALL/1990s", "metric": "row", "published": "present",
                     "new": "missing", "delta": None, "limit": None}]


def _publish_baseline(dest, fake_read, now=T0):
    return run_export(None, dest, now=now)


def test_export_within_tolerance_publishes(tmp_path, fake_read):
    dest = LocalDest(tmp_path)
    _publish_baseline(dest, fake_read)
    res = run_export(None, dest, force=True, now=T0.replace(hour=13))
    assert res.status == "success" and res.headline_diff == []
    assert dest.get_manifest()["run_id"] == res.run_id


def _move_headline(snap):
    """National upper share of claims 30.2 -> ~37 %: far outside tolerance (reconciles)."""
    for r in snap.headline:
        if r["state"] == "ALL":
            r.update(hl("ALL", r["period"], 130, 15, 70, 3, "160001.00", "6000.50",
                        "13000.89", "10.00"))
    for r in snap.headline:
        if r["state"] == "LA":
            r.update(hl("LA", r["period"], 30, 5, 40, 1, "60000.75", "1000.00", "4000.40", "0.00"))


def test_export_outside_tolerance_fails_and_keeps_manifest(tmp_path, fake_read):
    dest = LocalDest(tmp_path)
    first = _publish_baseline(dest, fake_read)
    before = (tmp_path / "manifest.json").read_bytes()
    _move_headline(fake_read["snap"])
    lc = LogConn()
    with pytest.raises(HeadlineChangeError) as ei:
        run_export(None, dest, log_conn=lc, force=True, now=T0.replace(hour=13))
    assert "ALL/ALL pct_upper_claims" in str(ei.value) and "--accept-headline-change" in str(ei.value)
    assert (tmp_path / "manifest.json").read_bytes() == before
    assert dest.list_runs() == [first.run_id]
    status, params, error, _ = lc.sql[-1][1]
    assert status == "failed" and error.startswith("HeadlineChangeError")
    assert {d["scope"] for d in params.obj["headline_diff"]} >= {"ALL/ALL"}


def test_dry_run_reports_a_headline_change(tmp_path, fake_read):
    dest = LocalDest(tmp_path)
    _publish_baseline(dest, fake_read)
    _move_headline(fake_read["snap"])
    with pytest.raises(HeadlineChangeError):
        run_export(None, dest, force=True, dry_run=True, now=T0.replace(hour=13))


def test_accept_headline_change_publishes_and_logs(tmp_path, fake_read):
    dest = LocalDest(tmp_path)
    _publish_baseline(dest, fake_read)
    _move_headline(fake_read["snap"])
    lc = LogConn()
    res = run_export(None, dest, log_conn=lc, force=True, accept_headline_change=True,
                     now=T0.replace(hour=13))
    assert res.status == "success" and res.headline_diff
    assert dest.get_manifest()["run_id"] == res.run_id
    status, params, _, _ = lc.sql[-1][1]
    assert status == "success" and params.obj["headline_change_accepted"] is True


def test_empty_destination_passes_with_warning(tmp_path, fake_read, caplog):
    res = run_export(None, LocalDest(tmp_path), now=T0)
    assert res.status == "success"
    assert "nothing to compare the headline with" in caplog.text


def test_unreadable_published_headline_fails_closed(tmp_path, fake_read):
    dest = LocalDest(tmp_path)
    first = _publish_baseline(dest, fake_read)
    (tmp_path / first.run_id / "headline.json").unlink()
    with pytest.raises(HeadlineChangeError, match="cannot read the published headline of run"):
        run_export(None, dest, force=True, now=T0.replace(hour=13))
    assert dest.get_manifest()["run_id"] == first.run_id
    # a reviewed re-run may proceed
    res = run_export(None, dest, force=True, accept_headline_change=True, now=T0.replace(hour=14))
    assert dest.get_manifest()["run_id"] == res.run_id


def test_legacy_full_manifest_is_a_valid_baseline(tmp_path, fake_read):
    """The live manifest of run 20261201T124017Z-local still carries `files`."""
    dest = LocalDest(tmp_path)
    first = _publish_baseline(dest, fake_read)
    (tmp_path / "manifest.json").write_bytes(
        (tmp_path / first.run_id / "manifest.json").read_bytes())
    res = run_export(None, dest, force=True, now=T0.replace(hour=13))
    assert res.status == "success"


# ---------------------------------------------------------------------------- local destination
def test_local_export_writes_run_then_manifest(tmp_path, fake_read):
    res = run_export(None, LocalDest(tmp_path), now=T0)
    assert res.status == "success" and res.run_id == "20261201T120000Z-local"
    public = (tmp_path / "manifest.json").read_bytes()
    m = json.loads(public)
    validate("manifest", m)
    assert set(m) == {"schema_version", "run_id", "generated_at", "data_as_of"}
    assert m["run_id"] == res.run_id
    assert m["data_as_of"]["last_successful_transform"] == "2026-11-30T15:56:34Z"
    # the full manifest (file list + checksums) lives in the run
    full = json.loads((tmp_path / res.run_id / "manifest.json").read_bytes())
    validate("run_manifest", full)
    assert {k: v for k, v in full.items() if k != "files"} == m
    import hashlib
    for f in full["files"]:
        body = (tmp_path / res.run_id / f["path"]).read_bytes()
        assert len(body) == f["bytes"] and hashlib.sha256(body).hexdigest() == f["sha256"]
    assert {"manifest.json", "public-manifest.json"}.isdisjoint(f["path"] for f in full["files"])
    assert res.files == len(full["files"]) + 1
    # rollback copy: byte-identical to the public manifest
    assert (tmp_path / res.run_id / "public-manifest.json").read_bytes() == public


def test_rollback_copy_restores_a_clean_public_manifest(tmp_path, fake_read):
    dest = LocalDest(tmp_path)
    first = run_export(None, dest, now=T0)
    run_export(None, dest, force=True, now=T0.replace(hour=13))
    # rollback = copy data/<old>/public-manifest.json -> data/manifest.json
    (tmp_path / "manifest.json").write_bytes(
        (tmp_path / first.run_id / "public-manifest.json").read_bytes())
    m = dest.get_manifest()
    validate("manifest", m)
    assert m["run_id"] == first.run_id


def test_skip_when_destination_has_this_transform(tmp_path, fake_read):
    dest = LocalDest(tmp_path)
    first = run_export(None, dest, now=T0)
    again = run_export(None, dest, now=T0.replace(hour=13))
    assert again.status == "skipped" and again.run_id == first.run_id
    forced = run_export(None, dest, force=True, now=T0.replace(hour=14))
    assert forced.status == "success" and dest.list_runs() == [first.run_id, forced.run_id]


def test_dry_run_writes_nothing(tmp_path, fake_read):
    res = run_export(None, LocalDest(tmp_path / "d"), dry_run=True, now=T0)
    assert res.status == "success" and not (tmp_path / "d").exists()


# ---------------------------------------------------------------------------- prune
def test_select_prune_keeps_newest_and_protected():
    runs = [f"2026120{d}T000000Z-e{d}" for d in range(1, 7)] + ["junk", "20261201T000000Z"]
    assert select_prune(runs, keep=3, protect=set()) == [
        "20261201T000000Z-e1", "20261202T000000Z-e2", "20261203T000000Z-e3"]
    assert select_prune(runs, keep=3, protect={"20261202T000000Z-e2"}) == [
        "20261201T000000Z-e1", "20261203T000000Z-e3"]
    assert select_prune(runs[:2], keep=3, protect=set()) == []
    with pytest.raises(ValueError):
        select_prune(runs, keep=0, protect=set())


def test_prune_after_export_local(tmp_path, fake_read):
    dest = LocalDest(tmp_path)
    ids = []
    for h in range(5):
        ids.append(run_export(None, dest, force=True,
                              now=T0.replace(hour=h)).run_id)
    assert dest.list_runs() == ids[-3:]
    (tmp_path / "unrelated").mkdir()
    run_export(None, dest, force=True, now=T0.replace(hour=6))
    assert (tmp_path / "unrelated").exists()


def test_prune_never_deletes_the_run_the_manifest_points_to(tmp_path, fake_read):
    """A rollback pointed the manifest at an old run; a later export must not delete it."""
    dest = LocalDest(tmp_path)
    ids = [run_export(None, dest, force=True,
                      now=T0.replace(hour=h)).run_id for h in range(3)]

    real_put = dest.put_manifest

    def put_then_rollback(body):  # simulate an operator rolling back right after the write
        real_put(body)
        m = json.loads(body)
        m["run_id"] = ids[0]
        real_put(json.dumps(m).encode())

    dest.put_manifest = put_then_rollback
    run_export(None, dest, force=True, now=T0.replace(hour=5))
    assert ids[0] in dest.list_runs()


# ---------------------------------------------------------------------------- S3 (moto)
@pytest.fixture
def s3():
    moto = pytest.importorskip("moto")
    import boto3

    os.environ.setdefault("AWS_ACCESS_KEY_ID", "testing")
    os.environ.setdefault("AWS_SECRET_ACCESS_KEY", "testing")
    with moto.mock_aws():
        c = boto3.client("s3", region_name="us-east-2")
        c.create_bucket(Bucket="site", CreateBucketConfiguration={"LocationConstraint": "us-east-2"})
        c.put_object(Bucket="site", Key="site/index.html", Body=b"<html>")
        yield c


def test_s3_export_headers_prune_and_scope(s3, fake_read):
    dest = parse_dest("s3://site/data", s3_client=s3)
    ids = [run_export(None, dest, force=True,
                      now=T0.replace(hour=h)).run_id for h in range(4)]
    assert dest.list_runs() == ids[1:]
    run = s3.head_object(Bucket="site", Key=f"data/{ids[-1]}/headline.json")
    assert run["ContentType"] == "application/json" and run["CacheControl"] == CACHE_RUN
    man = s3.head_object(Bucket="site", Key="data/manifest.json")
    assert man["ContentType"] == "application/json" and man["CacheControl"] == CACHE_MANIFEST
    assert json.loads(s3.get_object(Bucket="site", Key="data/manifest.json")["Body"].read())[
        "run_id"] == ids[-1]
    keys = [o["Key"] for o in s3.list_objects_v2(Bucket="site")["Contents"]]
    assert "site/index.html" in keys
    assert not any(k.startswith(f"data/{ids[0]}/") for k in keys)


def test_s3_skip_uses_existing_manifest(s3, fake_read):
    dest = parse_dest("s3://site/data", s3_client=s3)
    run_export(None, dest, now=T0)
    assert run_export(None, dest, now=T0.replace(hour=1)).status == "skipped"


class DeniedS3:
    """The exporter's view of the bucket: no GetObject."""
    def get_object(self, **kw):
        from botocore.exceptions import ClientError
        raise ClientError({"Error": {"Code": "AccessDenied"}}, "GetObject")


def test_s3_reads_published_files_through_the_public_url(monkeypatch):
    seen = []

    class R:
        def __init__(self, url):
            self.status_code = 404 if "missing" in url else 200
            self.content = b'{"run_id":"20261201T124017Z-local"}'

        def raise_for_status(self):
            pass

        def json(self):
            return json.loads(self.content)

    monkeypatch.setattr("requests.get", lambda url, timeout: seen.append(url) or R(url))
    d = S3Dest("b", "data", client=DeniedS3(),
               public_manifest_url="https://floods.example/data/manifest.json")
    assert d.get_manifest() == {"run_id": "20261201T124017Z-local"}
    assert d.get_run_file("20261201T124017Z-local", "headline.json") is not None
    assert seen == ["https://floods.example/data/manifest.json",
                    "https://floods.example/data/20261201T124017Z-local/headline.json"]
    monkeypatch.setattr("requests.get", lambda url, timeout: R("missing"))
    assert d.get_run_file("20261201T124017Z-local", "headline.json") is None


def test_s3_without_get_or_public_url_fails_closed():
    d = S3Dest("b", "data", client=DeniedS3())
    with pytest.raises(PermissionError):
        d.get_manifest()


@pytest.mark.parametrize("url", ["s3://site/site", "s3://site/", "s3://site/database",
                                 "http://x/data", "file://host/x"])
def test_parse_dest_refuses_other_places(url):
    with pytest.raises(ValueError):
        parse_dest(url, s3_client=object())


def test_s3_delete_run_validates_name():
    d = S3Dest("b", "data", client=object())
    with pytest.raises(AssertionError):
        d.delete_run("site")


# ---------------------------------------------------------------------------- run logging
class LogConn:
    def __init__(self, fail=False):
        self.fail, self.sql = fail, []

    def execute(self, sql, params=None):
        self.sql.append((sql, params))
        if self.fail:
            raise PermissionError("permission denied for schema meta")

        class C:
            def fetchone(self_):
                return (77,)
        return C()

    def commit(self):
        pass

    def rollback(self):
        pass


def test_run_logging_records_export(tmp_path, fake_read):
    lc = LogConn()
    res = run_export(None, LocalDest(tmp_path), log_conn=lc, now=T0)
    assert res.run_id.endswith("-e77")
    assert "source) VALUES ('export')" in lc.sql[0][0]
    status, params, error, rid = lc.sql[-1][1]
    assert (status, error, rid) == ("success", None, 77)
    assert "pruned" not in params.obj and params.obj["files"] == res.files


def test_run_logging_degrades(tmp_path, fake_read):
    res = run_export(None, LocalDest(tmp_path), log_conn=LogConn(fail=True),
                     now=T0)
    assert res.status == "success" and res.run_id.endswith("-local")


def test_failed_export_is_logged(tmp_path, fake_read):
    fake_read["snap"].totals["events_all"] = [(9, 9, Decimal(9))]
    lc = LogConn()
    with pytest.raises(ReconciliationError):
        run_export(None, LocalDest(tmp_path), log_conn=lc, now=T0)
    assert lc.sql[-1][1][0] == "failed"


# ---------------------------------------------------------------------------- CLI gating
def test_nightly_is_a_noop_unless_enabled(monkeypatch):
    from dw_etl.__main__ import main

    monkeypatch.delenv("DW_EXPORT_ENABLED", raising=False)
    monkeypatch.setattr("psycopg.connect", lambda *a, **k: pytest.fail("must not connect"))
    assert main(["export", "--nightly", "--dest", "s3://site/data"]) == 0
    monkeypatch.setenv("DW_EXPORT_ENABLED", "false")
    assert main(["export", "--nightly"]) == 0


def test_cli_headline_change_exits_3_and_accept_flag_is_passed(monkeypatch):
    from contextlib import nullcontext

    from dw_etl.__main__ import main

    seen = {}

    def fake_run(*a, **kw):
        seen.update(kw)
        if not kw["accept_headline_change"]:
            raise HeadlineChangeError("headline outside tolerance", [])
        return export.Result("success", run_id="20261201T120000Z-e1")

    monkeypatch.setattr("psycopg.connect", lambda *a, **k: nullcontext(object()))
    monkeypatch.setattr("dw_etl.load.try_lock", lambda conn, name: True)
    monkeypatch.setattr(export, "run_export", fake_run)
    assert main(["export", "--dest", "file:///tmp/x", "--dry-run"]) == 3
    assert main(["export", "--dest", "file:///tmp/x", "--dry-run",
                 "--accept-headline-change"]) == 0
    assert seen["accept_headline_change"] is True


# ---------------------------------------------------------------------------- TypeScript types
def test_typescript_types_are_current():
    committed = (ROOT / "web" / "src" / "data" / "types.ts").read_text()
    assert committed == generate(), "run: python -m dw_etl.export.gen_ts > web/src/data/types.ts"


# ---------------------------------------------------------------------------- integration
DSN = os.environ.get("DW_EXPORT_TEST_DSN")


@pytest.mark.skipif(not DSN, reason="DW_EXPORT_TEST_DSN not set")
def test_integration_real_warehouse_to_temp_dir(tmp_path):
    import psycopg

    with psycopg.connect(DSN) as conn:
        snap = export.read_snapshot(conn)
    raw = prepare(copy.deepcopy(snap), "20261201T000000Z-local", T0).raw
    with psycopg.connect(DSN) as conn:
        res = run_export(conn, LocalDest(tmp_path), now=T0)
    assert res.status == "success" and res.over_target == []
    m = json.loads((tmp_path / res.run_id / "manifest.json").read_bytes())
    assert {f["path"] for f in m["files"]} == set(raw)
    h = json.loads((tmp_path / res.run_id / "headline.json").read_bytes())
    c = {k: i for i, k in enumerate(h["columns"])}
    allall = next(r for r in h["rows"] if r[c["state"]] == "ALL" and r[c["period"]] == "ALL")
    assert [allall[c[k]] for k in ("pct_outside_upper_claims", "pct_outside_lower_claims",
                                   "pct_outside_upper_paid", "pct_outside_lower_paid")] == [
        23.9, 20.7, 7.8, 6.8]
