---
title: "Flood-Relevant Matching Fix"
snapshot: 2026-12-02
source: Obsidian vault, dev-brain/02-Projects/data-scraper-warehouse/Flood-Relevant Matching Fix.md
---

# Flood-Relevant Matching Fix

Phase 2, 2026-11-30. Follows [Match Audit 2026-11-30](match-audit-2026-11-30.md). Back to [tasks](tasks.md).

**Status: done. Deployed, verified, merged, and `main` deployed (2026-11-30).**
- **Code:** [PR #1](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/1) merged to `main` as merge commit `3f1d72a`, keeping the history `7483f65` (audit) → `dcdf486` → `613936e` (fix). The `analytics/match-audit` and `fix/flood-relevant-matching` branches are deleted.
- **Production:** V005 is applied, transform run 32 succeeded, and CT 220 runs `main` (`3f1d72a`).
- **Queries:** the dry-run and diagnostic queries are in the repo at `analytics/diagnostics/05–08_*.sql`, run read-only as `analyst_ro`.

## Final rule
A declaration is **flood-relevant** if `declaration_type IN ('DR','EM')` AND either:
- `incident_type` is flagged in `core.ref_incident_type`: Flood, Hurricane, Severe Storm, Coastal Storm, Tropical Storm, Tropical Depression, Typhoon, Dam/Levee Break, Mud/Landslide, Tsunami (reason `incident_type`); or
- the title matches, case-insensitive with word boundaries (reason `title`):
  `\m(flood(s|ing)?|mudslides?|mudflows?|debris flows?|landslides?|storm surge|levees?|dam (break|failure)|tsunami|tidal|seismic (sea )?waves?|ice jams?|snow ?melt|coastal storms?|typhoons?|hurricanes?|tropical storms?)\M`

"Heavy rain(s)" is deliberately **not** a term. All judgement-call declarations are kept: if FEMA named flooding, the rule applies.

Claims match only flood-relevant declarations: same county; loss date inclusive between begin and coalesce(end, begin + 30). The tiebreak (DR, then earliest declared, then disaster number) applies after filtering.

**Implementation:**
- V005 adds `core.ref_incident_type` (all 28 types), an FK from `dim_disaster.incident_type`, and `dim_disaster.is_flood_relevant` / `flood_relevance_reason`.
- `02_dim_disaster` computes the new columns, and `04_fct_nfip_claim` filters on them.
- **An unknown incident type fails the transform loudly:** the error names the type, and 03/04 don't run until a migration classifies it.
- After any `ref_incident_type` change, run `dw-etl transform --force`; otherwise the nightly run skips.

## Regex extension: per-term delta
Extension from the first rule (decided 2026-11-30). Each row counts declarations newly qualifying (not flood-relevant before) and claims newly matched (no candidate before).

| term | new declarations | new claims |
|---|--:|--:|
| levee → levees? | 0 | 0 |
| seismic (sea )?waves? | 2 (DR-169 CA 1964, DR-490 HI 1975) | 0 |
| ice jams? | 1 (DR-734 NY 1985) | 0 |
| snow ?melt | 1 (DR-734, same declaration) | 0 |
| coastal storms? | 1 (EM-3099 ME 1993) | 9 |
| typhoons? | 1 (EM-3659 GU 2026, type Other) | 0 |
| hurricanes? | 0 | 0 |
| tropical storms? | 0 | 0 |
| **any new term (distinct)** | **5** | **9** |

Matched total: **1,811,510** (first rule 1,811,501, +9). Title-only declarations: 83 (was 78); 46 of them win ≥1 claim, 15,289 claims in total.

## Comparison: current (before) vs. type list vs. final rule
Re-matched from `fct_disaster_area`. % are of all claims in the period. The "type+title" column is the final rule; after the deploy, the stored match equals it in every period.

| period | claims | m_before | m_type | m_type_title | %before | %type | %type+title | %$before | %$type | %$type+title |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| 1970s | 123,272 | 2,544 | 2,405 | 2,410 | 2.1 | 2.0 | 2.0 | 3.1 | 3.1 | 3.1 |
| 1980s | 387,344 | 102,189 | 101,075 | 101,932 | 26.4 | 26.1 | 26.3 | 44.9 | 44.5 | 44.8 |
| 1990s | 529,694 | 361,967 | 344,605 | 356,742 | 68.3 | 65.1 | 67.3 | 80.9 | 76.7 | 80.4 |
| 2000s | 705,871 | 573,739 | 571,162 | 571,988 | 81.3 | 80.9 | 81.0 | 94.3 | 94.2 | 94.2 |
| 2010s | 696,618 | 557,050 | 556,280 | 556,787 | 80.0 | 79.9 | 79.9 | 93.2 | 93.1 | 93.2 |
| 2020 | 33,185 | 32,700 | 17,686 | 17,687 | 98.5 | 53.3 | 53.3 | 99.0 | 62.3 | 62.3 |
| 2021 | 46,699 | 46,617 | 33,458 | 34,291 | 99.8 | 71.6 | 73.4 | 99.8 | 85.6 | 87.5 |
| 2022 | 60,273 | 60,151 | 53,099 | 53,103 | 99.8 | 88.1 | 88.1 | 99.9 | 97.1 | 97.1 |
| 2023 | 21,694 | 15,548 | 13,452 | 13,452 | 71.7 | 62.0 | 62.0 | 85.0 | 81.1 | 81.1 |
| 2024-26 | 126,414 | 103,225 | 103,025 | 103,118 | 81.7 | 81.5 | 81.6 | 93.5 | 93.4 | 93.5 |
| **total** | 2,731,064 | 1,855,730 | 1,796,247 | 1,811,510 | 67.9 | 65.8 | 66.3 | 91.2 | 89.9 | 90.2 |

- Net effect: 44,220 fewer matched claims (−1.6 pts of claims, −1.0 pt of $), concentrated in 2020–2023.
- Titles add 15,263 claims over the type list, mostly in the 1990s (+12,137; DR-982 alone 9,982) and 2021 (+833).

## Declarations that qualify ONLY by title (final rule)
83 declarations. `matched` = claims won after the tiebreak; `covered` = claims inside its county and window.

| # | decl | incident_type | st | declared | title | matched | covered |
|---|---|---|---|---|---|--:|--:|
| 982 | DR | Tornado | FL | 1993-03-13 | TORNADOES, FLOODING, HIGH WINDS & TIDES, FREEZING | 9982 | 9982 |
| 1033 | DR | Tornado | GA | 1994-07-07 | TORNADOES, FLOODING TORRENTIAL RAIN(TROP STORM ALBERTO) | 1003 | 1003 |
| 4601 | DR | Tornado | TN | 2021-05-08 | SEVERE STORMS, TORNADOES, AND FLOODING | 831 | 831 |
| 804 | DR | Tornado | LA | 1987-11-30 | TORNADOES & FLOODING | 438 | 438 |
| 716 | DR | Tornado | NE | 1984-07-03 | TORNADOES & FLOODING | 418 | 418 |
| 1484 | DR | Tornado | OH | 2003-08-01 | TORNADOES, FLOODING, SEVERE STORMS, AND HIGH WINDS | 369 | 369 |
| 1416 | DR | Tornado | IL | 2002-05-21 | SEVERE STORMS, TORNADOES AND FLOODING | 296 | 296 |
| 1058 | DR | Tornado | OK | 1995-06-26 | TORNADOES, SEVERE STORMS AND FLOODING | 265 | 265 |
| 4117 | DR | Tornado | OK | 2013-05-20 | SEVERE STORMS, TORNADOES, AND FLOODING | 230 | 230 |
| 1132 | DR | Fire | WV | 1996-08-14 | HEAVY RAINS, HIGH WINDS, FLOODING, AND SLIDES | 225 | 225 |
| 1196 | DR | Snowstorm | NY | 1998-01-06 | SEVERE STORMS AND FLOODING | 213 | 213 |
| 4353 | DR | Fire | CA | 2018-01-02 | WILDFIRES, FLOODING, MUDFLOWS, AND DEBRIS FLOWS | 207 | 207 |
| 1167 | DR | Tornado | TN | 1997-03-07 | HEAVY RAINS, TORNADOES, FLOODING, HAIL, HIGH WINDS | 175 | 175 |
| 1005 | DR | Fire | CA | 1993-10-28 | FIRES, MUD/LANDSLIDES, FLOODING, SOIL EROSION | 114 | 114 |
| 4795 | DR | Fire | NM | 2024-06-20 | SOUTH FORK FIRE, SALT FIRE, AND FLOODING | 87 | 87 |
| 1731 | DR | Fire | CA | 2007-10-24 | WILDFIRES, FLOODING, MUD FLOWS, AND DEBRIS FLOWS | 68 | 68 |
| 1498 | DR | Fire | CA | 2003-10-27 | WILDFIRES, FLOODING, MUDFLOW AND DEBRIS FLOW DIRECTLY RELATED T | 58 | 58 |
| 1288 | DR | Severe Ice Storm | MN | 1999-08-26 | SEVERE ICE STORM AND FLOODING | 49 | 49 |
| 1020 | DR | Tornado | GA | 1994-03-31 | TORNADOES, FLOODING, AND SEVERE STORMS | 36 | 36 |
| 909 | DR | Snowstorm | AK | 1991-05-30 | HEAVY SNOW, ICE JAMS & FLOODING | 34 | 34 |
| 1813 | DR | Severe Ice Storm | MA | 2009-01-05 | SEVERE WINTER STORM AND FLOODING | 26 | 26 |
| 1014 | DR | Snowstorm | VA | 1994-03-10 | SEVERE ICE STORMS, FLOODING | 17 | 17 |
| 1323 | DR | Tornado | TX | 2000-04-07 | SEVERE STORMS, TORNADOES AND FLOODING | 16 | 16 |
| 901 | DR | Snowstorm | ME | 1991-04-19 | SEVERE STORMS, ICE JAMS & FLOODING | 15 | 15 |
| 4295 | DR | Tornado | MS | 2017-01-25 | SEVERE STORMS, TORNADOES, STRAIGHT-LINE WINDS, AND FLOODING | 15 | 15 |
| 4447 | DR | Tornado | OH | 2019-06-18 | SEVERE STORMS, STRAIGHT-LINE WINDS, TORNADOES, FLOODING, LANDSLIDES, AND MUDSLIDE | 12 | 12 |
| 1818 | DR | Severe Ice Storm | KY | 2009-02-05 | SEVERE WINTER STORM AND FLOODING | 9 | 9 |
| 3099 | EM | Snowstorm | ME | 1993-03-15 | BLIZZARDS, SEVERE WINDS & SNOWFALL, COASTAL STORM | 9 | 9 |
| 4204 | DR | Snowstorm | NY | 2014-12-22 | SEVERE WINTER STORM, SNOWSTORM, AND FLOODING | 9 | 9 |
| 4216 | DR | Snowstorm | KY | 2015-04-30 | SEVERE WINTER STORMS, SNOWSTORMS, FLOODING, LANDSLIDES, AND MUDSLIDES | 9 | 9 |
| 1310 | DR | Tornado | KY | 2000-01-10 | TORNADOES, SEVERE STORMS, TORRENTIAL RAINS, AND FLASH FLOODING | 7 | 7 |
| 4211 | DR | Severe Ice Storm | TN | 2015-04-02 | SEVERE WINTER STORM AND FLOODING | 7 | 7 |
| 4297 | DR | Tornado | GA | 2017-01-26 | SEVERE STORMS, TORNADOES, STRAIGHT-LINE WINDS, AND FLOODING | 7 | 7 |
| 579 | DR | Tornado | MO | 1979-04-21 | TORNADOES, TORRENTIAL RAIN & FLOODING | 5 | 5 |
| 1921 | DR | Tornado | MN | 2010-07-02 | SEVERE STORMS, TORNADOES, AND FLOODING | 5 | 5 |
| 4776 | DR | Tornado | OK | 2024-04-30 | SEVERE STORMS, STRAIGHT-LINE WINDS, TORNADOES, AND FLOODING | 5 | 5 |
| 4652 | DR | Fire | NM | 2022-05-04 | WILDFIRES, STRAIGHT-LINE WINDS, FLOODING, MUDFLOWS, AND DEBRIS FLOWS | 4 | 4 |
| 4324 | DR | Tornado | OK | 2017-07-25 | SEVERE STORMS, TORNADOES, STRAIGHT-LINE WINDS, AND FLOODING | 3 | 3 |
| 1821 | DR | Severe Ice Storm | TN | 2009-02-17 | SEVERE WINTER STORM AND FLOODING | 2 | 2 |
| 4319 | DR | Snowstorm | KS | 2017-06-16 | SEVERE WINTER STORM, SNOWSTORM, STRAIGHT-LINE WINDS, AND FLOODING | 2 | 2 |
| 4592 | DR | Severe Ice Storm | KY | 2021-03-31 | SEVERE WINTER STORMS, LANDSLIDES, AND MUDSLIDES | 2 | 2 |
| 697 | DR | Snowstorm | ID | 1984-02-16 | ICE JAMS AND FLOODING | 1 | 1 |
| 1676 | DR | Severe Ice Storm | MO | 2007-01-15 | SEVERE WINTER STORMS AND FLOODING | 1 | 1 |
| 4243 | DR | Fire | WA | 2015-10-20 | WILDFIRES AND MUDSLIDES | 1 | 1 |
| 4476 | DR | Tornado | TN | 2020-03-05 | SEVERE STORMS, TORNADOES, STRAIGHT-LINE WINDS, AND FLOODING | 1 | 1 |
| 4799 | DR | Winter Storm | NH | 2024-07-10 | SEVERE WINTER STORM AND FLOODING | 1 | 1 |
| 3272 | EM | Severe Ice Storm | OK | 2007-01-14 | SEVERE WINTER STORMS AND FLOODING | 0 | 1 |
| 71 | DR | Other | HI | 1957-03-16 | TIDAL WAVE | 0 | 0 |
| 75 | DR | Tornado | MO | 1957-05-22 | TORNADOES & FLOODS | 0 | 0 |
| 77 | DR | Tornado | AR | 1957-05-29 | TORNADOES, RAIN, HAIL & FLOODS | 0 | 0 |
| 85 | DR | Tornado | TX | 1958-06-06 | TORNADOES, RAIN, HAIL & FLOODS | 0 | 0 |
| 101 | DR | Other | HI | 1960-05-25 | TIDAL WAVES | 0 | 0 |
| 102 | DR | Tornado | AR | 1960-05-28 | TORNADOES & FLOODS | 0 | 0 |
| 169 | DR | Other | CA | 1964-04-01 | SEISMIC SEA WAVE | 0 | 0 |
| 192 | DR | Tornado | WI | 1965-04-21 | TORNADOES, SEVERE STORMS & FLOODING | 0 | 0 |
| 194 | DR | Tornado | IL | 1965-04-25 | TORNADOES, SEVERE STORMS & FLOODING | 0 | 0 |
| 199 | DR | Tornado | TX | 1965-06-19 | TORNADOES & FLOODING | 0 | 0 |
| 200 | DR | Tornado | CO | 1965-06-19 | TORNADOES, SEVERE STORMS & FLOODING | 0 | 0 |
| 229 | DR | Tornado | KS | 1967-07-18 | TORNADOES, SEVERE STORMS & FLOODING | 0 | 0 |
| 239 | DR | Tornado | AR | 1968-05-29 | TORNADOES, SEVERE STORMS & FLOODING | 0 | 0 |
| 242 | DR | Tornado | IL | 1968-06-05 | TORNADOES, SEVERE STORMS & FLOODING | 0 | 0 |
| 266 | DR | Tornado | OH | 1969-07-15 | TORNADOES, SEVERE STORMS & FLOODING | 0 | 0 |
| 267 | DR | Tornado | KS | 1969-07-15 | TORNADOES, SEVERE STORMS & FLOODING | 0 | 0 |
| 286 | DR | Tornado | TX | 1970-05-13 | TORNADOES, WINDSTORMS & FLOODING | 0 | 0 |
| 369 | DR | Tornado | AL | 1973-03-27 | TORNADOES & FLOODING | 0 | 0 |
| 370 | DR | Tornado | GA | 1973-04-04 | TORNADOES & FLOODING | 0 | 0 |
| 490 | DR | Earthquake | HI | 1975-12-07 | EARTHQUAKE, SEISMIC WAVES & VOLCANIC ERUPTION | 0 | 0 |
| 494 | DR | Severe Ice Storm | NY | 1976-03-19 | ICE STORM,SEVERE STORMS & FLOODING | 0 | 0 |
| 535 | DR | Tornado | MO | 1977-05-07 | TORNADOES & FLOODING | 0 | 0 |
| 734 | DR | Snowstorm | NY | 1985-03-22 | SNOW MELT & ICE JAMS | 0 | 0 |
| 1280 | DR | Tornado | SD | 1999-06-09 | SEVERE STORMS, TORNADOES AND FLOODING | 0 | 0 |
| 1432 | DR | Tornado | WI | 2002-09-10 | SEVERE STORMS, TORNADOES AND FLOODING | 0 | 0 |
| 1748 | DR | Severe Ice Storm | MO | 2008-03-12 | SEVERE WINTER STORMS AND FLOODING | 0 | 0 |
| 1859 | DR | Earthquake | AS | 2009-09-29 | EARTHQUAKE,TSUNAMI, AND FLOODING | 0 | 0 |
| 3125 | EM | Tornado | AR | 1998-04-22 | TORNADOES, FLOODING HIGH WINDS | 0 | 0 |
| 3575 | EM | Tornado | KY | 2021-12-11 | SEVERE STORMS, STRAIGHT-LINE WINDS, FLOODING, AND TORNADOES | 0 | 0 |
| 3659 | EM | Other | GU | 2026-10-17 | TYPHOON CHAMPI | 0 | 0 |
| 4179 | DR | Tornado | NE | 2014-06-17 | SEVERE STORMS, TORNADOES, STRAIGHT-LINE WINDS, AND FLOODING | 0 | 0 |
| 4208 | DR | Snowstorm | ME | 2015-03-12 | SEVERE WINTER STORM, SNOWSTORM, AND FLOODING | 0 | 0 |
| 4247 | DR | Severe Ice Storm | OK | 2015-12-29 | SEVERE WINTER STORMS AND FLOODING | 0 | 0 |
| 4630 | DR | Tornado | KY | 2021-12-12 | SEVERE STORMS, STRAIGHT-LINE WINDS, FLOODING, AND TORNADOES | 0 | 0 |
| 4707 | DR | Winter Storm | CA | 2023-04-25 | SEVERE WINTER STORMS AND MUDSLIDES | 0 | 0 |
| 4944 | DR | Fire | CO | 2026-09-01 | WILDFIRES, FLOODING, AND MUDSLIDES | 0 | 0 |

**False-positive review (first pass, unchanged):**
- **No mechanical false positives**, e.g. nothing matched on "damage".
- **Judgement calls are kept by decision:** tornado-led multi-hazard declarations (4630/3575, 4295, 4297, 4324, 4776) and winter-storm "AND FLOODING" DRs, under 200 claims in total.
- **The big title-only winners are real floods:** DR-982 (March 1993 "Storm of the Century", coastal surge), DR-1033 (TS Alberto), DR-4601 (TN 2021), and the CA post-fire debris-flow DRs.

## Early-decade coverage (first dry run)
Declarations by declaration decade:

| decl decade | declarations | ≥1 county row | statewide only | no area rows | avg county rows |
|---|--:|--:|--:|--:|--:|
| 1950s | 94 | 1 | 93 | 0 | 0.0 |
| 1960s | 184 | 95 | 89 | 0 | 8.3 |
| 1970s | 443 | 400 | 43 | 0 | 12.4 |
| 1980s | 286 | 249 | 37 | 0 | 7.5 |
| 1990s | 737 | 550 | 187 | 0 | 13.6 |
| 2000s | 1,265 | 1,257 | 8 | 0 | 13.8 |
| 2010s | 1,185 | 1,156 | 29 | 0 | 11.4 |
| 2020s | 1,095 | 991 | 104 | 0 | 17.1 |
| total | 5,289 | 4,699 | 590 | 0 | 13.0 |

County claims whose county has any declaration (any type) in the same decade:

| loss decade | county claims | in county w/ decl | % claims | % $ |
|---|--:|--:|--:|--:|
| 1970s | 112,775 | 105,719 | 93.7 | 96.0 |
| 1980s | 349,105 | 298,160 | 85.4 | 91.2 |
| 1990s | 522,346 | 519,485 | 99.5 | 99.7 |
| 2000s | 702,643 | 702,600 | 100.0 | 100.0 |
| 2010s | 693,963 | 690,059 | 99.4 | 99.8 |
| 2020s | 287,806 | 287,806 | 100.0 | 100.0 |
| total | 2,668,638 | 2,603,829 | 97.6 | 99.6 |

## Incident-date reliability and proposed cutoff (`08_incident_date_reliability.sql`)
Flood-relevant DR/EM only (final rule). Left columns are by declaration year; claim columns are by loss year. NFIP claims start in 1978.

| year | decls | % begin = decl | median lag (d) | median window (d) | loss-yr claims | matched | % matched | % of county claims |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| 1970 | 16 | 100.0 | 0 | 0 | | | | |
| 1971 | 12 | 100.0 | 0 | 0 | | | | |
| 1972 | 45 | 100.0 | 0 | 0 | | | | |
| 1973 | 43 | 100.0 | 0 | 0 | | | | |
| 1974 | 36 | 100.0 | 0 | 0 | | | | |
| 1975 | 31 | 100.0 | 0 | 0 | | | | |
| 1976 | 26 | 100.0 | 0 | 0 | | | | |
| 1977 | 18 | 94.4 | 0 | 0 | | | | |
| 1978 | 23 | 95.7 | 0 | 0 | 35,897 | 2,150 | 6.0 | 6.4 |
| 1979 | 41 | 100.0 | 0 | 0 | 87,375 | 260 | 0.3 | 0.3 |
| 1980 | 17 | 94.1 | 0 | 0 | 53,227 | 648 | 1.2 | 1.3 |
| 1981 | 12 | 100.0 | 0 | 0 | 31,174 | 254 | 0.8 | 0.9 |
| 1982 | 22 | 86.4 | 0 | 0 | 43,106 | 1,409 | 3.3 | 3.7 |
| 1983 | 20 | 45.0 | 4 | 0.5 | 70,446 | 17,694 | 25.1 | 28.8 |
| 1984 | 27 | 40.7 | 12 | 1 | 39,230 | 12,588 | 32.1 | 36.8 |
| 1985 | 23 | 26.1 | 9 | 0 | 52,305 | 24,937 | 47.7 | 55.3 |
| 1986 | 25 | 0.0 | 20 | 10 | 18,783 | 7,010 | 37.3 | 42.4 |
| 1987 | 17 | 0.0 | 16 | 9 | 18,724 | 4,256 | 22.7 | 24.9 |
| 1988 | 6 | 0.0 | 14 | 1.5 | 11,725 | 577 | 4.9 | 5.1 |
| 1989 | 24 | 0.0 | 23 | 5 | 48,624 | 32,559 | 67.0 | 68.2 |
| 1990 | 32 | 0.0 | 17 | 17.5 | 19,266 | 7,126 | 37.0 | 37.7 |
| 1991 | 34 | 0.0 | 14 | 12.5 | 36,599 | 16,139 | 44.1 | 44.7 |
| 1992 | 33 | 6.1 | 17 | 3 | 61,551 | 50,270 | 81.7 | 82.4 |
| 1993 | 28 | 0.0 | 26 | 37.5 | 45,979 | 30,632 | 66.6 | 68.1 |
| 1994 | 28 | 0.0 | 18 | 19.5 | 28,632 | 12,684 | 44.3 | 44.5 |
| 1995 | 29 | 6.9 | 16 | 7 | 79,582 | 50,039 | 62.9 | 63.1 |
| 1996 | 62 | 0.0 | 10 | 11.5 | 68,135 | 49,979 | 73.4 | 74.9 |
| 1997 | 42 | 0.0 | 15.5 | 17 | 38,160 | 21,761 | 57.0 | 57.4 |
| 1998 | 66 | 6.1 | 9.5 | 12 | 83,619 | 62,090 | 74.3 | 76.7 |
| 1999 | 54 | 9.3 | 7 | 7 | 68,171 | 56,022 | 82.2 | 82.4 |
| 2000 | 38 | 0.0 | 13.5 | 7.5 | 23,247 | 13,813 | 59.4 | 59.6 |

**Proposed cutoff: loss year 1986** (not built; decision pending in [tasks](tasks.md)).
- **Through 1982:** 86–100% of declarations have begin = declaration date, with a 0-day median lag and window. The claim match rate is 0.3–6%.
- **1983–85 is a transition:** begin = decl is 26–45%, and the match rate is 25–48% and rising.
- **From 1986, begin = decl is 0%:** later stray years are 6–9%, which is ordinary same-day declarations. The median lag is a plausible 7–26 days, and windows are non-zero.
- **After 1986 the match rate stops being an artifact:** year-to-year swings track flood activity, not recording practice. For example, 1988 was a drought year with 6 declarations and 4.9% matched; 1989 is 67%. From 1992 on it's consistently 44–82%.
- **Alternative:** if the headline needs whole decades, start at the 1990s and report 1986–89 separately.

Earlier coverage finding still stands: the low early rates are mainly this incident-date artifact, not missing area data. The 1950s are also statewide-only (93 of 94 declarations).

## Deploy and verification (2026-11-30)
**Pre-checks:**
- `schema_migrations` held V001–V004.
- CT 220 ran `main` (`7d8f743`), with no ETL running.
- There were still 28 incident types.

**Steps:**
1. Applied V005 as `dw_migrator` (`-1`, `ON_ERROR_STOP`).
2. Deployed `613936e` via `git archive` (file hashes match; wrapper unchanged).
3. Ran `dw-etl transform --force`: **run 32 success**, 13:23:50 → 13:29:27 UTC (5m37s), 157,168 rows. That was 2,781 `dim_disaster` rows re-flagged and 154,387 `fct_nfip_claim` rows re-matched.

**Checks (as `analyst_ro`):**

| check | expected | result |
|---|---|---|
| transform run | success | run 32 success |
| fct_nfip_claim rows | 2,731,064 | 2,731,064 ✅ |
| sum(total_paid) | $89,990,038,937.60 | $89,990,038,937.60 ✅ |
| mart v_county_year_summary totals | = facts | 2,731,064 / $89,990,038,937.60 ✅ |
| mart v_disaster_claims matched | = matched facts | 1,811,510 / $81,205,125,767.57 ✅ |
| matched claims | 1,811,510 (dry run) | 1,811,510 ✅ |
| matched to non-flood-relevant | 0 | 0 ✅ |
| matched to Biological / FM | 0 / 0 | 0 / 0 ✅ |
| matched via title-only declarations | 15,289 | 15,289 ✅ |
| 2020 match rate | ≈ 53% | 53.3% ✅ |
| other periods | = dry run | identical in every period ✅ |

Declarations now: 2,698 flood-relevant by type, 83 by title, 2,508 not flood-relevant.

## Merge and redeploy of `main` (2026-11-30)
- **Merge:** [PR #1](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/1) merged with a merge commit (not squash): `3f1d72a`, parents `7d8f743` + `613936e`. Its tree is identical to `613936e`, which was already running.
- **Redeploy:** `main` deployed to CT 220 via `git archive` **without** `--force`, since the code is the same and the data needs no rebuild. All 39 files in `main` are hash-identical on CT 220. The installed `/usr/local/bin/dw-etl` equals the repo copy (wrapper unchanged since `7d8f743`). `dw-etl --help` and `dw-etl transform --help` exit 0.
- **Branches:** `analytics/match-audit` and `fix/flood-relevant-matching` deleted locally and on origin.

**Rollback:** redeploy `7d8f743` and run `dw-etl transform --force`. V005 can stay: the old transform ignores the new columns, and the FK still rejects unknown types.
