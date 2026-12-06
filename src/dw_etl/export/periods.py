"""Periods of loss: the one definition the export, the reconciliation and the headline guard share.

Since V009 (2026-12-06) mart.mv_outside_state_period files loss years 1986+ under '1986-89', then
one period per decade ('1990s', '2000s', '2010s', '2020s', '2030s', ...). The OPEN period (still
receiving claims, shown "to date") is the decade of the latest loss year in the data; nothing in
the code names it. Exports before V009 called the 2020s '2020-26' (LEGACY): the headline guard
maps that name, so the first export after V009 is compared figure by figure, not as a renamed row.
"""
from __future__ import annotations

import re

FIRST_YEAR = 1986
ALL = "ALL"
LEGACY = {"2020-26": "2020s"}
_DECADE = re.compile(r"^([0-9]{3}0)s$")


def period_of(year: int) -> str:
    """Period key of a loss year (1986+), as V009's CASE."""
    if year < FIRST_YEAR:
        raise ValueError(f"loss year {year} is before {FIRST_YEAR}: not in any headline period")
    return "1986-89" if year <= 1989 else f"{year // 10 * 10}s"


def canonical(period: str) -> str:
    return LEGACY.get(period, period)


def bounds(period: str) -> tuple[int, int]:
    """First and last loss year a period can hold ('2020s' -> (2020, 2029))."""
    p = canonical(period)
    if p == "1986-89":
        return 1986, 1989
    m = _DECADE.match(p)
    if not m or int(m.group(1)) < 1990:
        raise ValueError(f"not a period of loss: {period!r}")
    y0 = int(m.group(1))
    return y0, y0 + 9


def ordered(periods) -> list[str]:
    """Chronological, ALL last; duplicates dropped."""
    ps = set(periods)
    return sorted((p for p in ps if p != ALL), key=lambda p: bounds(p)[0]) + \
        ([ALL] if ALL in ps else [])


def periods_through(latest: int) -> list[str]:
    """Every period from 1986 up to the one holding `latest`."""
    return ordered({period_of(y) for y in range(FIRST_YEAR, latest + 1)})


def open_period(periods) -> str | None:
    """The latest period among `periods` (ALL ignored): the one still receiving claims."""
    ps = [p for p in ordered(canonical(p) for p in periods) if p != ALL]
    return ps[-1] if ps else None
