"""Read mart.* (one snapshot) and turn the rows into the export payloads.

Column lists come from the JSON Schemas (`columns` const), so the schema is the single source of
truth for what each file contains and in which order.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import ROUND_HALF_UP, Decimal
from functools import cache
from importlib.resources import files
from typing import Any

SCHEMA_VERSION = 1
SCHEMAS = files(__package__) / "schemas"


@cache
def schema(name: str) -> dict:
    return json.loads((SCHEMAS / f"{name}.schema.json").read_text())


def columns(name: str) -> list[str]:
    return list(schema(name)["properties"]["columns"]["const"])


# ---------------------------------------------------------------------------- value conversion
def is_money(col: str) -> bool:
    return col == "paid" or col.startswith(("paid_", "avg_paid")) or col == "total_paid"


def convert(col: str, v: Any) -> Any:
    """Shares as published by the MV (numeric, 1 dp) -> JSON number; money -> whole dollars
    (half up); dates -> ISO; counts stay ints. None stays None."""
    if v is None:
        return None
    if isinstance(v, Decimal):
        if col.startswith("pct_"):
            return float(v)
        if is_money(col):
            return int(v.quantize(Decimal(1), rounding=ROUND_HALF_UP))
        return int(v) if v == v.to_integral_value() else float(v)
    if isinstance(v, datetime):
        return iso_utc(v)
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, str):
        return v.rstrip()  # char(n) padding
    return v


def iso_utc(ts: datetime | None) -> str | None:
    if ts is None:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=UTC)
    return ts.astimezone(UTC).isoformat().replace("+00:00", "Z")


def row(cols: list[str], values: dict) -> list:
    return [convert(c, values[c]) for c in cols]


# ---------------------------------------------------------------------------- reading
@dataclass
class Snapshot:
    """Everything the export reads, from one REPEATABLE READ snapshot."""
    freshness: list[dict]
    headline: list[dict]
    counties: list[dict]
    county_year: list[dict]
    disasters: list[dict]
    disaster_counties: list[dict]
    events: list[dict]
    # independent SQL aggregates for reconciliation
    totals: dict = field(default_factory=dict)


Q = {
    "freshness": "SELECT * FROM mart.v_data_freshness ORDER BY dataset",
    "headline": "SELECT * FROM mart.mv_outside_state_period "
                "ORDER BY state = 'ALL' DESC, state, period",
    "counties": """
        SELECT fips5, min(county_name) AS county_name, min(state_code) AS state_code,
               count(DISTINCT (county_name, state_code)) AS variants
          FROM (SELECT fips5, county_name, state_code FROM mart.mv_county_year_flood
                UNION SELECT fips5, county_name, state_code FROM mart.mv_disaster_county_claims
                UNION SELECT fips5, county_name, state_code FROM mart.mv_undeclared_flood_events) u
         GROUP BY fips5 ORDER BY fips5""",
    "county_year": "SELECT * FROM mart.mv_county_year_flood ORDER BY year, fips5",
    "disasters": "SELECT * FROM mart.v_disaster_claims WHERE is_flood_relevant "
                 "ORDER BY disaster_number",
    "disaster_counties": "SELECT * FROM mart.mv_disaster_county_claims "
                         "ORDER BY disaster_number, fips5",
    "events": "SELECT * FROM mart.mv_undeclared_flood_events ORDER BY loss_date, fips5",
}

TOTALS = {
    "headline_rows": "SELECT count(*) FROM mart.mv_outside_state_period",
    "county_year_by_year": """
        SELECT year, count(*), sum(claims), sum(matched), sum(outside_state_declared),
               sum(outside_undeclared), sum(paid_total), sum(paid_matched),
               sum(paid_outside_state_declared), sum(paid_outside_undeclared),
               sum(flood_declarations)
          FROM mart.mv_county_year_flood GROUP BY year ORDER BY year""",
    "county_year_all": """
        SELECT count(*), sum(claims), sum(matched), sum(outside_state_declared),
               sum(outside_undeclared), sum(paid_total), sum(paid_matched),
               sum(paid_outside_state_declared), sum(paid_outside_undeclared),
               sum(flood_declarations)
          FROM mart.mv_county_year_flood""",
    "disaster_by_number": "SELECT disaster_number, count(*), sum(claims), sum(paid) "
                          "FROM mart.mv_disaster_county_claims GROUP BY 1 ORDER BY 1",
    "disaster_all": "SELECT count(*), sum(claims), sum(paid) FROM mart.mv_disaster_county_claims",
    "events_all": "SELECT count(*), sum(claims), sum(paid) FROM mart.mv_undeclared_flood_events",
}


def read_snapshot(conn) -> Snapshot:
    """One read-only REPEATABLE READ transaction, so a concurrent MV refresh can't mix states."""
    from psycopg import IsolationLevel
    from psycopg.rows import dict_row

    conn.rollback()  # attributes can only change outside a transaction
    conn.isolation_level = IsolationLevel.REPEATABLE_READ
    conn.read_only = True
    try:
        with conn.cursor(row_factory=dict_row) as cur:
            data = {k: cur.execute(sql).fetchall() for k, sql in Q.items()}
        totals = {k: conn.execute(sql).fetchall() for k, sql in TOTALS.items()}
    finally:
        conn.rollback()
    return Snapshot(**data, totals=totals)


# ---------------------------------------------------------------------------- payloads
PERIODS = ["1986-89", "1990s", "2000s", "2010s", "2020-26", "ALL"]


def build_headline(rows: list[dict]) -> dict:
    cols = columns("headline")
    return {"schema_version": SCHEMA_VERSION, "periods": PERIODS, "columns": cols,
            "rows": [row(cols, r) for r in rows]}


def build_counties(rows: list[dict]) -> dict:
    bad = [r["fips5"] for r in rows if r.get("variants", 1) != 1]
    if bad:
        raise ValueError(f"counties with more than one name/state across the MVs: {bad[:10]}")
    return {"schema_version": SCHEMA_VERSION, "columns": columns("counties"),
            "counties": {r["fips5"]: [convert("county_name", r["county_name"]),
                                      convert("state_code", r["state_code"])] for r in rows}}


def build_county_years(rows: list[dict]) -> tuple[dict, dict[int, dict]]:
    """county_year/index.json and one payload per year."""
    cols = columns("county_year")
    by_year: dict[int, dict] = {}
    for r in rows:
        y = int(r["year"])
        p = by_year.get(y)
        if p is None:
            p = by_year[y] = {"schema_version": SCHEMA_VERSION, "year": y,
                              "is_reliable_period": bool(r["is_reliable_period"]),
                              "columns": cols, "rows": []}
        elif p["is_reliable_period"] != bool(r["is_reliable_period"]):
            raise ValueError(f"is_reliable_period is not constant within year {y}")
        p["rows"].append(row(cols, r))

    metrics = [c for c in cols if c not in ("fips5", "in_designation_gap")]
    ranges = {}
    for m in metrics:
        i = cols.index(m)
        allv = [r[i] for p in by_year.values() for r in p["rows"]]
        rel = [r[i] for p in by_year.values() if p["is_reliable_period"] for r in p["rows"]]
        ranges[m] = {"min": min(allv, default=0), "max": max(allv, default=0),
                     "min_reliable": min(rel, default=None), "max_reliable": max(rel, default=None)}
    index = {"schema_version": SCHEMA_VERSION,
             "years": [{"year": y, "is_reliable_period": p["is_reliable_period"],
                        "rows": len(p["rows"])} for y, p in sorted(by_year.items())],
             "metrics": ranges}
    return index, by_year


def build_disasters(index_rows: list[dict], county_rows: list[dict]) -> tuple[dict, dict[int, dict]]:
    """disasters/index.json (flood-relevant declarations) and one payload per declaration with
    matched claims."""
    icols = columns("disasters_index")
    index = {"schema_version": SCHEMA_VERSION, "columns": icols,
             "rows": [row(icols, r) for r in index_rows]}
    cols = columns("disaster")
    per: dict[int, dict] = {}
    for r in county_rows:
        n = int(r["disaster_number"])
        per.setdefault(n, {"schema_version": SCHEMA_VERSION, "disaster_number": n,
                           "columns": cols, "rows": []})["rows"].append(row(cols, r))
    return index, per


def build_events(rows: list[dict]) -> dict:
    cols = columns("events")
    return {"schema_version": SCHEMA_VERSION,
            "default_filter": {"match_status": "outside_undeclared", "is_reliable_period": True},
            "columns": cols, "rows": [row(cols, r) for r in rows]}


def build_data_as_of(freshness: list[dict]) -> dict:
    transforms = {r["last_successful_transform"] for r in freshness}
    last = max((t for t in transforms if t is not None), default=None)
    return {"last_successful_transform": iso_utc(last),
            "datasets": [{"dataset": r["dataset"],
                          "fema_last_refresh": iso_utc(r["fema_last_refresh"]),
                          "last_successful_ingest": iso_utc(r["last_successful_ingest"]),
                          "staging_records": int(r["staging_records"]),
                          "core_rows": None if r["core_rows"] is None else int(r["core_rows"])}
                         for r in freshness]}


def build_run_files(snap: Snapshot) -> dict[str, dict]:
    """path (relative to data/<run_id>/) -> payload."""
    out: dict[str, dict] = {"headline.json": build_headline(snap.headline),
                            "counties.json": build_counties(snap.counties)}
    cy_index, cy = build_county_years(snap.county_year)
    out["county_year/index.json"] = cy_index
    for y, p in sorted(cy.items()):
        out[f"county_year/{y}.json"] = p
    d_index, per = build_disasters(snap.disasters, snap.disaster_counties)
    out["disasters/index.json"] = d_index
    for n, p in sorted(per.items()):
        out[f"disasters/{n}.json"] = p
    out["events.json"] = build_events(snap.events)
    return out


def schema_for(path: str) -> str:
    if path.startswith("county_year/"):
        return "county_year_index" if path.endswith("index.json") else "county_year"
    if path.startswith("disasters/"):
        return "disasters_index" if path.endswith("index.json") else "disaster"
    return path.removesuffix(".json")


def row_count(payload: dict) -> int:
    if "rows" in payload:
        return len(payload["rows"])
    if "counties" in payload:
        return len(payload["counties"])
    if "years" in payload:
        return len(payload["years"])
    return 0


def dumps(payload: dict) -> bytes:
    return json.dumps(payload, separators=(",", ":"), ensure_ascii=False,
                      allow_nan=False).encode("utf-8")
