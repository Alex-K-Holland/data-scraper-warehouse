"""Headline guard: the new export's national figures against the LAST PUBLISHED export.

A FEMA reload or a code change that moves the public headline by more than the tolerances below
stops the export (no files, no manifest, non-zero exit, `failed` in meta.etl_runs with the diff)
until someone reviews it and re-runs with `--accept-headline-change`. Real events move the open
period (the decade of the latest loss year, periods.py) more than the closed ones, so it gets a
wider band. Which period is open is read from the two files, never named in code: when a new
decade starts, its row is new (reported as a change) and the previous decade becomes closed.
Legacy period names (the pre-V009 '2020-26') are mapped to today's ('2020s') before comparing.

Compared: the national rows (state = 'ALL') of headline.json. Shares are recomputed to 2 dp from
the counts and dollars in the file (the same ratios the reconciliation checks against the
published 1-dp values), so a 0.04 pt drift doesn't flip a rounded digit into a failure.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from decimal import Decimal

from . import periods as P
from .reconcile import outside_shares

SHARES = ("pct_upper_claims", "pct_lower_claims", "pct_upper_paid", "pct_lower_paid")


# ---------------------------------------------------------------------------- thresholds
@dataclass(frozen=True)
class Tolerance:
    """Every threshold of the headline guard. Shares in percentage points (absolute)."""
    all_share_pt: Decimal = Decimal("0.5")          # ALL/ALL, each of the four shares
    all_claims_max_drop: Decimal = Decimal("0.01")  # ALL/ALL claims may fall by at most 1 %
    closed_share_pt: Decimal = Decimal("0.5")       # ALL/<closed period>, each share
    open_share_pt: Decimal = Decimal("2.0")         # ALL/<open period> (latest decade), each share


TOLERANCE = Tolerance()


class HeadlineChangeError(Exception):
    """The headline moved outside tolerance, or the published one could not be read."""

    def __init__(self, message: str, diff: list[dict]):
        super().__init__(message)
        self.diff = diff


# ---------------------------------------------------------------------------- comparison
def _load(headline: bytes | dict) -> dict:
    return json.loads(headline) if isinstance(headline, bytes | bytearray | str) else headline


def open_period(published: dict, new: dict) -> str | None:
    """The decade of the latest loss year (the new file's, else the published one's); files from
    before 2026-12-06 carry no latest_loss_year: then the latest period in either file."""
    for h in (new, published):
        if h.get("latest_loss_year") is not None:
            return P.period_of(h["latest_loss_year"])
    return P.open_period([*published.get("periods", []), *new.get("periods", [])])


def national_figures(headline: bytes | dict) -> dict[str, dict]:
    """period -> {claims, pct_*} for the state = 'ALL' rows of a headline.json (legacy period
    names mapped to today's)."""
    h = _load(headline)
    c = {k: i for i, k in enumerate(h["columns"])}
    out = {}
    for r in h["rows"]:
        if r[c["state"]] == "ALL":
            out[P.canonical(r[c["period"]])] = {"claims": r[c["claims"]], **outside_shares(r, c)}
    return out


def _num(v) -> float | None:
    return None if v is None else float(v)


def compare(published: bytes | dict, new: bytes | dict,
            tol: Tolerance = TOLERANCE) -> list[dict]:
    """Violations as dicts (scope, metric, published, new, delta, limit); [] = within tolerance."""
    published, new = _load(published), _load(new)
    old, cur = national_figures(published), national_figures(new)
    open_p = open_period(published, new)
    limits = {p: tol.all_share_pt if p == P.ALL
              else tol.open_share_pt if p == open_p else tol.closed_share_pt
              for p in P.ordered([P.ALL, *old, *cur])}
    diff: list[dict] = []
    for period, limit in limits.items():
        scope = f"ALL/{period}"
        if period not in old and period not in cur:
            continue
        if period not in old or period not in cur:
            diff.append({"scope": scope, "metric": "row",
                         "published": "present" if period in old else "missing",
                         "new": "present" if period in cur else "missing",
                         "delta": None, "limit": None})
            continue
        for m in SHARES:
            a, b = old[period][m], cur[period][m]
            if a is None and b is None:
                continue
            delta = None if a is None or b is None else b - a
            if delta is None or abs(delta) > limit:
                diff.append({"scope": scope, "metric": m, "published": _num(a), "new": _num(b),
                             "delta": _num(delta), "limit": float(limit)})
    if "ALL" in old and "ALL" in cur:
        a, b = old["ALL"]["claims"], cur["ALL"]["claims"]
        floor = Decimal(a) * (1 - tol.all_claims_max_drop)
        if b < floor:
            diff.append({"scope": "ALL/ALL", "metric": "claims", "published": a, "new": b,
                         "delta": b - a, "limit": -float(tol.all_claims_max_drop)})
    return diff


def describe(diff: list[dict]) -> str:
    parts = []
    for d in diff:
        if d["scope"] == "baseline":
            parts.append(f"cannot read the published headline of run {d['published']} "
                         f"({d['error']})")
        elif d["metric"] == "row":
            parts.append(f"{d['scope']}: published {d['published']}, new {d['new']}")
        elif d["metric"] == "claims":
            parts.append(f"{d['scope']} claims {d['published']:,} -> {d['new']:,} "
                         f"({d['delta']:+,}; max drop {-d['limit']:.0%})")
        elif d["delta"] is None:
            parts.append(f"{d['scope']} {d['metric']} {d['published']} -> {d['new']}")
        else:
            parts.append(f"{d['scope']} {d['metric']} {d['published']:.2f} -> {d['new']:.2f} "
                         f"({d['delta']:+.2f} pt; limit ±{d['limit']} pt)")
    return "; ".join(parts)
