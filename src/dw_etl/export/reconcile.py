"""Checks on the serialized files (parsed back from the bytes that will be uploaded) against
independent SQL aggregates and the pinned headline figures. Any error aborts the export before
anything is written, so no manifest ever points at a run that failed a check."""
from __future__ import annotations

import json
from decimal import ROUND_HALF_UP, Decimal
from importlib.resources import files
from pathlib import Path


class ReconciliationError(Exception):
    def __init__(self, errors: list[str]):
        super().__init__(f"{len(errors)} reconciliation error(s): " + "; ".join(errors[:20]))
        self.errors = errors


def load_expected(path: str | None = None) -> dict:
    """Pinned ALL/ALL headline figures. A FEMA reload that moves them aborts the export until
    someone reviews the new numbers and updates the file (or points DW_EXPORT_EXPECTED at one)."""
    text = (Path(path).read_text() if path
            else (files(__package__) / "expected.json").read_text())
    return json.loads(text)


def pct(num: Decimal | int, den: Decimal | int, places: str = "0.01") -> Decimal | None:
    if not den:
        return None
    return (Decimal(100) * Decimal(num) / Decimal(den)).quantize(Decimal(places), ROUND_HALF_UP)


def _money_ok(file_sum: int, sql_sum, rows: int) -> bool:
    """Each value was rounded to whole dollars, so the sums may differ by at most 0.5 per row."""
    return abs(Decimal(file_sum) - Decimal(sql_sum or 0)) <= Decimal("0.5") * rows


def _table(raw: dict[str, bytes], path: str) -> tuple[dict, dict[str, int]]:
    p = json.loads(raw[path])
    return p, {c: i for i, c in enumerate(p["columns"])}


def _sum(p: dict, i: int) -> int:
    return sum(r[i] or 0 for r in p["rows"])


def reconcile(raw: dict[str, bytes], totals: dict, expected: dict | None) -> list[str]:
    errs: list[str] = []

    # --- headline
    h, c = _table(raw, "headline.json")
    if len(h["rows"]) != totals["headline_rows"][0][0]:
        errs.append(f"headline rows {len(h['rows'])} != MV {totals['headline_rows'][0][0]}")
    allall = [r for r in h["rows"] if r[c["state"]] == "ALL" and r[c["period"]] == "ALL"]
    if len(allall) != 1:
        errs.append(f"headline has {len(allall)} ALL/ALL rows")
    else:
        a = allall[0]
        states = sum(r[c["claims"]] for r in h["rows"]
                     if r[c["period"]] == "ALL" and r[c["state"]] != "ALL")
        if states != a[c["claims"]]:
            errs.append(f"headline state rows sum to {states} claims, ALL/ALL has {a[c['claims']]}")
        m, o1, o2 = (a[c[k]] for k in ("matched", "outside_state_declared", "outside_undeclared"))
        pm, p1, p2 = (a[c[k]] for k in ("paid_matched", "paid_outside_state_declared",
                                        "paid_outside_undeclared"))
        ratios = {"pct_upper_claims": (o1 + o2, m + o1 + o2), "pct_lower_claims": (o2, m + o1 + o2),
                  "pct_upper_paid": (p1 + p2, pm + p1 + p2), "pct_lower_paid": (p2, pm + p1 + p2)}
        got = {"claims": a[c["claims"]], **{k: pct(*v) for k, v in ratios.items()}}
        published = {"pct_upper_claims": "pct_outside_upper_claims",
                     "pct_lower_claims": "pct_outside_lower_claims",
                     "pct_upper_paid": "pct_outside_upper_paid",
                     "pct_lower_paid": "pct_outside_lower_paid"}
        for k, col in published.items():
            # the 1-dp share the site shows must match the share recomputed from the file
            one = pct(*ratios[k], places="0.1")
            if one is not None and Decimal(str(a[c[col]])) != one:
                errs.append(f"headline {col} {a[c[col]]} != recomputed {one}")
        for k, want in (expected or {}).items():
            if k.startswith("_"):
                continue
            g = got.get(k)
            if g is None or Decimal(str(g)) != Decimal(str(want)):
                errs.append(f"headline ALL/ALL {k} = {g}, expected {want}")

    # --- counties: every fips referenced anywhere is named
    counties = json.loads(raw["counties.json"])["counties"]

    # --- county_year
    idx = json.loads(raw["county_year/index.json"])
    years = [y["year"] for y in idx["years"]]
    sql_years = {r[0]: r[1:] for r in totals["county_year_by_year"]}
    if set(years) != set(sql_years):
        errs.append(f"county_year years {sorted(set(years) ^ set(sql_years))} differ from the MV")
    cnt_cols = ["claims", "matched", "outside_state_declared", "outside_undeclared"]
    money_cols = ["paid_total", "paid_matched", "paid_outside_state_declared",
                  "paid_outside_undeclared"]
    grand = {k: 0 for k in cnt_cols + money_cols + ["flood_declarations", "rows"]}
    for y in idx["years"]:
        path = f"county_year/{y['year']}.json"
        if path not in raw:
            errs.append(f"{path} missing")
            continue
        p, c = _table(raw, path)
        if p["year"] != y["year"] or len(p["rows"]) != y["rows"]:
            errs.append(f"{path}: index says {y['rows']} rows, file has {len(p['rows'])}")
        missing = {r[c["fips5"]] for r in p["rows"]} - counties.keys()
        if missing:
            errs.append(f"{path}: fips not in counties.json: {sorted(missing)[:5]}")
        s = sql_years.get(y["year"])
        if s is None:
            continue
        n, *sums = s
        sql = dict(zip(cnt_cols + money_cols + ["flood_declarations"], sums))
        if len(p["rows"]) != n:
            errs.append(f"{path}: {len(p['rows'])} rows, MV {n}")
        grand["rows"] += len(p["rows"])
        for k in cnt_cols + ["flood_declarations"]:
            v = _sum(p, c[k])
            grand[k] += v
            if v != sql[k]:
                errs.append(f"{path}: {k} {v} != MV {sql[k]}")
        for k in money_cols:
            v = _sum(p, c[k])
            grand[k] += v
            if not _money_ok(v, sql[k], len(p["rows"])):
                errs.append(f"{path}: {k} {v} != MV {sql[k]}")
    n, *sums = totals["county_year_all"][0]
    sql = dict(zip(cnt_cols + money_cols + ["flood_declarations"], sums))
    if grand["rows"] != n:
        errs.append(f"county_year: {grand['rows']} rows in files, MV {n}")
    for k in cnt_cols + ["flood_declarations"]:
        if grand[k] != sql[k]:
            errs.append(f"county_year total {k} {grand[k]} != MV {sql[k]}")
    for k in money_cols:
        if not _money_ok(grand[k], sql[k], grand["rows"]):
            errs.append(f"county_year total {k} {grand[k]} != MV {sql[k]}")

    # --- disasters
    di, dc = _table(raw, "disasters/index.json")
    index_claims = {r[dc["disaster_number"]]: r[dc["claims"]] for r in di["rows"]}
    with_claims = {n for n, k in index_claims.items() if k > 0}
    have = {int(p.removeprefix("disasters/").removesuffix(".json")) for p in raw
            if p.startswith("disasters/") and not p.endswith("index.json")}
    if have != with_claims:
        errs.append(f"disaster files != index declarations with claims: "
                    f"{sorted(have ^ with_claims)[:10]}")
    sql_d = {r[0]: r[1:] for r in totals["disaster_by_number"]}
    if set(sql_d) != have:
        errs.append(f"disaster files != MV declarations: {sorted(set(sql_d) ^ have)[:10]}")
    rows = claims = paid = 0
    for num in sorted(have):
        path = f"disasters/{num}.json"
        p, c = _table(raw, path)
        k, d = _sum(p, c["claims"]), _sum(p, c["paid"])
        rows, claims, paid = rows + len(p["rows"]), claims + k, paid + d
        missing = {r[c["fips5"]] for r in p["rows"]} - counties.keys()
        if missing:
            errs.append(f"{path}: fips not in counties.json: {sorted(missing)[:5]}")
        if k != index_claims.get(num):
            errs.append(f"{path}: {k} claims, disasters/index.json says {index_claims.get(num)}")
        s = sql_d.get(num)
        if s and (len(p["rows"]) != s[0] or k != s[1] or not _money_ok(d, s[2], len(p["rows"]))):
            errs.append(f"{path}: ({len(p['rows'])}, {k}, {d}) != MV {tuple(s)}")
    n, k, d = totals["disaster_all"][0]
    if (rows, claims) != (n, k or 0) or not _money_ok(paid, d, rows):
        errs.append(f"disaster files total ({rows}, {claims}, {paid}) != MV ({n}, {k}, {d})")

    # --- events
    e, c = _table(raw, "events.json")
    n, k, d = totals["events_all"][0]
    ek, ed = _sum(e, c["claims"]), _sum(e, c["paid"])
    if len(e["rows"]) != n or ek != (k or 0) or not _money_ok(ed, d, n):
        errs.append(f"events ({len(e['rows'])}, {ek}, {ed}) != MV ({n}, {k}, {d})")
    missing = {r[c["fips5"]] for r in e["rows"]} - counties.keys()
    if missing:
        errs.append(f"events.json: fips not in counties.json: {sorted(missing)[:5]}")
    return errs
