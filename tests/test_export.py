# ruff: noqa: C408  (keyword dict() keeps the synthetic rows readable as column=value)
"""dw-etl export: serialization, schemas, reconciliation, destinations, prune, TS types.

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
from dw_etl.export.build import Snapshot, build_run_files, convert, dumps, schema_for
from dw_etl.export.dest import (
    CACHE_MANIFEST,
    CACHE_RUN,
    LocalDest,
    S3Dest,
    parse_dest,
    select_prune,
)
from dw_etl.export.gen_ts import generate
from dw_etl.export.reconcile import ReconciliationError, load_expected, reconcile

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
    }


SYN_EXPECTED = {"claims": 218, "pct_upper_claims": 30.23, "pct_lower_claims": 23.26,
                "pct_upper_paid": 10.62, "pct_lower_paid": 7.26}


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
    assert reconcile(_raw(s), s.totals, SYN_EXPECTED) == []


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
])
def test_reconcile_detects_mismatches(tamper, needle):
    s = synthetic()
    tamper(s)
    errs = reconcile(_raw(s), s.totals, SYN_EXPECTED)
    assert any(needle in e for e in errs), errs


def test_reconcile_checks_expected_headline():
    s = synthetic()
    errs = reconcile(_raw(s), s.totals, {**SYN_EXPECTED, "pct_lower_paid": 7.27})
    assert errs == ["headline ALL/ALL pct_lower_paid = 7.26, expected 7.27"]


def test_packaged_expected_is_the_known_headline():
    assert load_expected() | {"_comment": None} == {
        "_comment": None, "claims": 2318304, "pct_upper_claims": 23.86,
        "pct_lower_claims": 20.72, "pct_upper_paid": 7.78, "pct_lower_paid": 6.81}


def test_reconciliation_failure_writes_nothing(tmp_path, fake_read):
    fake_read["snap"].totals["events_all"] = [(2, 23, Decimal("2100.50"))]
    dest = LocalDest(tmp_path / "data")
    with pytest.raises(ReconciliationError):
        run_export(None, dest, expected=SYN_EXPECTED, now=T0)
    assert not (tmp_path / "data").exists()


def test_expected_mismatch_keeps_the_previous_manifest(tmp_path, fake_read):
    dest = LocalDest(tmp_path)
    first = run_export(None, dest, expected=SYN_EXPECTED, now=T0)
    before = (tmp_path / "manifest.json").read_bytes()
    with pytest.raises(ReconciliationError):
        run_export(None, dest, expected={**SYN_EXPECTED, "claims": 1}, force=True,
                   now=T0.replace(hour=13))
    assert (tmp_path / "manifest.json").read_bytes() == before
    assert dest.list_runs() == [first.run_id]


# ---------------------------------------------------------------------------- local destination
def test_local_export_writes_run_then_manifest(tmp_path, fake_read):
    res = run_export(None, LocalDest(tmp_path), expected=SYN_EXPECTED, now=T0)
    assert res.status == "success" and res.run_id == "20261201T120000Z-local"
    m = json.loads((tmp_path / "manifest.json").read_bytes())
    validate("manifest", m)
    assert m["run_id"] == res.run_id
    assert m["data_as_of"]["last_successful_transform"] == "2026-11-30T15:56:34Z"
    import hashlib
    for f in m["files"]:
        body = (tmp_path / res.run_id / f["path"]).read_bytes()
        assert len(body) == f["bytes"] and hashlib.sha256(body).hexdigest() == f["sha256"]
    assert res.files == len(m["files"]) + 1
    assert (tmp_path / res.run_id / "manifest.json").read_bytes() == (
        tmp_path / "manifest.json").read_bytes()


def test_skip_when_destination_has_this_transform(tmp_path, fake_read):
    dest = LocalDest(tmp_path)
    first = run_export(None, dest, expected=SYN_EXPECTED, now=T0)
    again = run_export(None, dest, expected=SYN_EXPECTED, now=T0.replace(hour=13))
    assert again.status == "skipped" and again.run_id == first.run_id
    forced = run_export(None, dest, expected=SYN_EXPECTED, force=True, now=T0.replace(hour=14))
    assert forced.status == "success" and dest.list_runs() == [first.run_id, forced.run_id]


def test_dry_run_writes_nothing(tmp_path, fake_read):
    res = run_export(None, LocalDest(tmp_path / "d"), expected=SYN_EXPECTED, dry_run=True, now=T0)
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
        ids.append(run_export(None, dest, expected=SYN_EXPECTED, force=True,
                              now=T0.replace(hour=h)).run_id)
    assert dest.list_runs() == ids[-3:]
    (tmp_path / "unrelated").mkdir()
    run_export(None, dest, expected=SYN_EXPECTED, force=True, now=T0.replace(hour=6))
    assert (tmp_path / "unrelated").exists()


def test_prune_never_deletes_the_run_the_manifest_points_to(tmp_path, fake_read):
    """A rollback pointed the manifest at an old run; a later export must not delete it."""
    dest = LocalDest(tmp_path)
    ids = [run_export(None, dest, expected=SYN_EXPECTED, force=True,
                      now=T0.replace(hour=h)).run_id for h in range(3)]

    real_put = dest.put_manifest

    def put_then_rollback(body):  # simulate an operator rolling back right after the write
        real_put(body)
        m = json.loads(body)
        m["run_id"] = ids[0]
        real_put(json.dumps(m).encode())

    dest.put_manifest = put_then_rollback
    run_export(None, dest, expected=SYN_EXPECTED, force=True, now=T0.replace(hour=5))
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
    ids = [run_export(None, dest, expected=SYN_EXPECTED, force=True,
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
    run_export(None, dest, expected=SYN_EXPECTED, now=T0)
    assert run_export(None, dest, expected=SYN_EXPECTED, now=T0.replace(hour=1)).status == "skipped"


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
    res = run_export(None, LocalDest(tmp_path), log_conn=lc, expected=SYN_EXPECTED, now=T0)
    assert res.run_id.endswith("-e77")
    assert "source) VALUES ('export')" in lc.sql[0][0]
    status, params, error, rid = lc.sql[-1][1]
    assert (status, error, rid) == ("success", None, 77)
    assert "pruned" not in params.obj and params.obj["files"] == res.files


def test_run_logging_degrades(tmp_path, fake_read):
    res = run_export(None, LocalDest(tmp_path), log_conn=LogConn(fail=True),
                     expected=SYN_EXPECTED, now=T0)
    assert res.status == "success" and res.run_id.endswith("-local")


def test_failed_export_is_logged(tmp_path, fake_read):
    fake_read["snap"].totals["events_all"] = [(9, 9, Decimal(9))]
    lc = LogConn()
    with pytest.raises(ReconciliationError):
        run_export(None, LocalDest(tmp_path), log_conn=lc, expected=SYN_EXPECTED, now=T0)
    assert lc.sql[-1][1][0] == "failed"


# ---------------------------------------------------------------------------- CLI gating
def test_nightly_is_a_noop_unless_enabled(monkeypatch):
    from dw_etl.__main__ import main

    monkeypatch.delenv("DW_EXPORT_ENABLED", raising=False)
    monkeypatch.setattr("psycopg.connect", lambda *a, **k: pytest.fail("must not connect"))
    assert main(["export", "--nightly", "--dest", "s3://site/data"]) == 0
    monkeypatch.setenv("DW_EXPORT_ENABLED", "false")
    assert main(["export", "--nightly"]) == 0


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
    raw, _manifest = prepare(copy.deepcopy(snap), "20261201T000000Z-local", T0, load_expected())
    with psycopg.connect(DSN) as conn:
        res = run_export(conn, LocalDest(tmp_path), expected=load_expected(), now=T0)
    assert res.status == "success" and res.over_target == []
    m = json.loads((tmp_path / "manifest.json").read_bytes())
    assert {f["path"] for f in m["files"]} == set(raw)
    h = json.loads((tmp_path / res.run_id / "headline.json").read_bytes())
    c = {k: i for i, k in enumerate(h["columns"])}
    allall = next(r for r in h["rows"] if r[c["state"]] == "ALL" and r[c["period"]] == "ALL")
    assert [allall[c[k]] for k in ("pct_outside_upper_claims", "pct_outside_lower_claims",
                                   "pct_outside_upper_paid", "pct_outside_lower_paid")] == [
        23.9, 20.7, 7.8, 6.8]
