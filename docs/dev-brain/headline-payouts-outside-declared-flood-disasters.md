---
title: "Headline - Payouts Outside Declared Flood Disasters"
snapshot: 2026-12-02
source: Obsidian vault, dev-brain/02-Projects/data-scraper-warehouse/Headline - Payouts Outside Declared Flood Disasters.md
---

# Headline: Payouts Outside Declared Flood Disasters

Phase 2, 2026-11-30. Follows [Flood-Relevant Matching Fix](flood-relevant-matching-fix.md) and [Match Audit 2026-11-30](match-audit-2026-11-30.md). Website layer: [Website Marts](website-marts.md). Back to [tasks](tasks.md).

**Status:** live in production as `mart.mv_outside_state_period` (V006, deployed 2026-11-30), with an **upper and a lower bound** (see Designation gaps below).
- **Branch:** `analytics/headline`, pushed, no PR yet. Commits `5c7a444` → `5b3cc1a` → `f670902` → `9afc2dd` → `0d9ceb3`.
- **Queries** in `analytics/headline/`, all read-only as `analyst_ro`:
  - `01_outside_declared_by_state_period.sql`, plus its CSV in `results/` (342 rows);
  - `02_near_miss_sensitivity.sql`;
  - `03_designation_gaps.sql`;
  - `04_designation_coverage_gaps.sql`.

## Definitions
- **matched:** `fct_nfip_claim.disaster_key IS NOT NULL`, i.e. `match_status = 'matched'`. Since V005 this means a flood-relevant DR/EM declaration designating the claim's county covers the loss date, between the incident begin date and coalesce(end, begin + 30), inclusive. A declaration is flood-relevant if its incident type is flagged in `core.ref_incident_type` or its title contains a flood term.
- **outside:** not matched, and the claim has a county (`dim_location.county_fips <> '000'`). Since V006 this is split in two:
  - **outside_state_declared:** a flood-relevant DR/EM declared in the same state (any designated area, statewide included) was active on the loss date, but it didn't designate this county. `state_disaster_key` names it, chosen with the same tiebreak (DR, then earliest declared, then number).
  - **outside_undeclared:** no flood declaration was active anywhere in the state.
- **no_county:** the claim sits on a statewide row (`000`) or on the Unknown member `00000` (state `UN`). These claims can't be matched, so they're excluded from the shares and reported separately as `pct_no_county`. They get no state check.
- **Headline share:**
  - **upper** = (outside_state_declared + outside_undeclared) / (matched + both). This is the original headline.
  - **lower** = outside_undeclared / the same denominator.

  Both are computed for claims and for `total_paid` (building + contents + ICC, gross, nominal dollars).
- **Period** is set by loss date: 1986-89, 1990s, 2000s, 2010s, 2020-26. `ALL` marks a rolled-up dimension.

## Cutoff: loss year 1986
Before 1986, FEMA recorded `incident_begin_date` = `declaration_date` with a zero-day window for most flood declarations:
- 86–100% of declarations through 1982;
- 26–45% in 1983–85;
- 0% from 1986.

Those windows can't contain the flood, so pre-1986 "outside" shares would be a recording artifact (see `08_incident_date_reliability.sql`).

**Excluded pre-1986 claims (loss years 1978–85):** 412,760 claims, $2,249,165,223.59, of which 59,940 are matched. These go in the methodology note.

## Reconciliation
| | claims | total_paid |
|---|--:|--:|
| ALL/ALL row (1986+) | 2,318,304 | $87,740,873,714.01 |
| pre-1986 | 412,760 | $2,249,165,223.59 |
| **sum** | **2,731,064** ✅ | **$89,990,038,937.60** ✅ |

Every claim joins `dim_date` and `dim_location`; there are 0 null or unjoined keys.

## National results: upper and lower bounds (production MV, 2026-11-30)
| period | claims | matched | outside, state declared | outside, undeclared | no county | upper claims % | lower claims % | upper $ % | lower $ % |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| 1986-89 | 97,856 | 44,402 | 3,144 | 45,011 | 5,299 | 52.0 | 48.6 | 26.1 | 24.4 |
| 1990s | 529,694 | 356,742 | 32,152 | 133,452 | 7,348 | 31.7 | 25.5 | 18.7 | 14.5 |
| 2000s | 705,871 | 571,988 | 14,127 | 116,528 | 3,228 | 18.6 | 16.6 | 5.7 | 5.1 |
| 2010s | 696,618 | 556,787 | 15,783 | 121,393 | 2,655 | 19.8 | 17.5 | 6.6 | 5.8 |
| 2020-26 | 288,265 | 221,651 | 6,561 | 59,594 | 459 | 23.0 | 20.7 | 8.2 | 7.5 |
| **ALL** | **2,318,304** | **1,751,570** | **71,767** | **475,978** | **18,989** | **23.8** | **20.7** | **7.8** | **6.8** |

**Dollars, all periods:**
- outside_state_declared: $847.9M, average $11,814.
- outside_undeclared: $5,956.1M, average $12,513.
- matched: average $46,081.

**Before the split (original single "outside" bucket):**

| period | outside | outside $M | avg $ matched | avg $ outside | % no county |
|---|--:|--:|--:|--:|--:|
| 1986-89 | 48,155 | 239.0 | 15,239 | 4,962 | 5.4 |
| 1990s | 165,604 | 1,220.6 | 14,842 | 7,371 | 1.4 |
| 2000s | 130,655 | 1,597.3 | 46,575 | 12,225 | 0.5 |
| 2010s | 137,176 | 2,192.5 | 55,327 | 15,983 | 0.4 |
| 2020-26 | 66,155 | 1,554.6 | 78,039 | 23,499 | 0.2 |
| **ALL** | **547,745** | **6,803.9** | **46,081** | **12,422** | **0.8** |

## States
**Top 10 by lower-bound claims share** (state totals, ≥ 5,000 claims)

| state | claims | lower claims % | upper claims % | lower $ % | upper $ % | undeclared $M | avg $ matched | avg $ undeclared |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| MI | 10,783 | 65.0 | 68.9 | 45.1 | 48.1 | 61.7 | 21,311 | 8,842 |
| OH | 21,696 | 56.1 | 60.8 | 49.9 | 52.6 | 176.1 | 19,697 | 14,504 |
| GA | 22,834 | 47.2 | 50.2 | 28.0 | 29.8 | 143.8 | 31,667 | 13,356 |
| KS | 6,114 | 40.6 | 49.1 | 23.7 | 32.6 | 25.6 | 23,613 | 10,390 |
| AR | 8,588 | 40.1 | 46.3 | 27.8 | 31.3 | 58.3 | 31,469 | 17,064 |
| MD | 18,099 | 39.7 | 46.3 | 25.4 | 29.4 | 81.9 | 23,656 | 11,503 |
| OK | 9,816 | 39.6 | 46.6 | 25.3 | 29.0 | 55.8 | 30,040 | 14,425 |
| IL | 38,568 | 38.8 | 45.5 | 27.5 | 32.3 | 148.0 | 17,513 | 9,999 |
| TN | 15,762 | 37.8 | 43.7 | 21.1 | 24.0 | 99.9 | 40,649 | 16,771 |
| IN | 16,309 | 37.5 | 41.4 | 24.3 | 26.6 | 77.5 | 24,563 | 12,725 |

**Top 10 by outside $M** (upper bound; from the first run)

| state | claims | % outside claims | % outside $ | outside $M | avg $ matched | avg $ outside |
|---|--:|--:|--:|--:|--:|--:|
| TX | 329,536 | 22.0 | 6.8 | 1,142.4 | 61,424 | 15,782 |
| LA | 418,264 | 17.0 | 4.3 | 874.5 | 56,866 | 12,312 |
| FL | 419,771 | 15.4 | 3.9 | 753.1 | 52,227 | 11,661 |
| NY | 139,314 | 27.2 | 6.9 | 391.9 | 51,948 | 10,382 |
| NJ | 181,758 | 19.1 | 5.6 | 357.6 | 41,262 | 10,304 |
| PA | 62,633 | 35.7 | 24.1 | 334.5 | 26,389 | 15,045 |
| NC | 106,649 | 22.5 | 12.7 | 290.2 | 24,307 | 12,176 |
| MS | 50,872 | 28.1 | 6.8 | 207.1 | 78,181 | 14,597 |
| OH | 21,696 | 60.8 | 52.6 | 185.6 | 19,697 | 14,100 |
| IL | 38,568 | 45.5 | 32.3 | 173.8 | 17,513 | 10,029 |

## Small cells (grey on the website)
35 of the 279 state × period cells have fewer than 100 claims (`is_small_cell` in the MV; 37 rows including rollups):
- by period: 14 in 1986-89, 6 in the 1990s, 5 in the 2000s, 3 in the 2010s, 7 in 2020-26;
- by state: AK, AS, CO, DC, GU, ID, MP, MT, ND, NM, NV, OR, SD, UN, UT, VI, VT, WY.

**Empty cells:** where a cell has no outside claims, the MV shows 0 for outside $ and for the dollar share, while the 01 query gives NULL. This affects 12 cells (AS, GU 1986-89, MP, UN). Decided 2026-11-30: keep the 0.

## Observations
- **Claims vs dollars:** 23.8% of claims are outside but only 7.8% of dollars. The average outside claim is $12.4k against $46.1k for a matched one. Outside claims are mostly small, local flooding, while declared events drive the large payouts. The website should present both shares together.
- **1986-89 is still high but not an artifact.** Fifteen state cells in that period have ≥ 100 claims and 0 matched, including FL (4,951 claims), NJ, GA, AL, TN and MD. A check found no flood-relevant declarations with incident begin in 1986-89 for FL, NJ, AL, GA, TN or CT, and only one each for MD, MS and VA. The dates look fine; few flood declarations were issued in those years.
- **Trend since the 2000s:** the upper share rises from 18.6% to 19.8% to 23.0% of claims (lower: 16.6, 17.5, 20.7). The average outside payout roughly doubles, from $12.2k to $23.5k (nominal).
- **Inland and Midwest states lead** on both bounds: MI and OH are a majority outside even at the lower bound.
- **AZ** (3,819 claims, below the threshold) is 74% outside on the upper bound.
- **PR:** 62.3% of its claims have no county (10,893 of 17,471), so it needs a footnote. `UN` is all no_county.

## Near-miss robustness check (2026-11-30)
- **Query:** `02_near_miss_sensitivity.sql` (15.4 s).
- **Method:** for each outside claim (1986+), find the gap in days to the nearest flood-relevant DR/EM window designated for the **same county**, before or after. No outside claim has a gap of 0.

| gap | outside claims | % of outside claims | outside $M | % of outside $ |
|---|--:|--:|--:|--:|
| 1–7 days | 22,867 | 4.2 | 325.5 | 4.8 |
| 8–30 | 37,999 | 6.9 | 473.7 | 7.0 |
| 31–90 | 54,437 | 9.9 | 714.3 | 10.5 |
| > 90 | 432,432 | 78.9 | 5,290.4 | 77.8 |
| county never had a flood declaration | 10 | 0.0 | 0.0 | 0.0 |

**By period** (% of outside claims / % of outside $)

| period | 1–7 | 8–30 | 31–90 | > 90 | none |
|---|--:|--:|--:|--:|--:|
| 1986-89 | 1.9 / 3.5 | 3.7 / 3.4 | 1.9 / 1.3 | 92.5 / 91.8 | – |
| 1990s | 3.5 / 4.5 | 4.2 / 3.8 | 10.7 / 11.1 | 81.5 / 80.6 | 7 claims |
| 2000s | 5.5 / 7.0 | 10.0 / 8.3 | 9.8 / 7.9 | 74.8 / 76.9 | 2 claims |
| 2010s | 4.5 / 4.3 | 8.2 / 7.6 | 11.6 / 12.4 | 75.7 / 75.7 | 1 claim |
| 2020-26 | 4.3 / 3.6 | 7.6 / 7.7 | 10.6 / 11.5 | 77.5 / 77.2 | – |

**Sensitivity: windows padded ±7 days** (footnote only; the rule is unchanged)

| period | outside | of which 1–7 days | % claims now → padded | % $ now → padded |
|---|--:|--:|---|---|
| 1986-89 | 48,155 | 908 | 52.0 → 51.0 | 26.1 → 25.2 |
| 1990s | 165,604 | 5,761 | 31.7 → 30.6 | 18.7 → 17.9 |
| 2000s | 130,655 | 7,152 | 18.6 → 17.6 | 5.7 → 5.3 |
| 2010s | 137,176 | 6,220 | 19.8 → 18.9 | 6.6 → 6.4 |
| 2020-26 | 66,155 | 2,826 | 23.0 → 22.0 | 8.2 → 7.9 |
| **ALL** | **547,745** | **22,867** | **23.8 → 22.8** | **7.8 → 7.4** |

The headline doesn't depend on where the window edges fall: padding moves it by 1.0 point of claims and 0.4 points of dollars.

## Designation gaps: decision and results (2026-11-30)
**Decision:** split "outside" in the fact table rather than footnote it. V006 adds `fct_nfip_claim.match_status` and `state_disaster_key`, and `04_fct_nfip_claim` computes them. The website shows both bounds, with **upper** = the original headline and **lower** = undeclared only.

**Results:**
- **Size:** 71,767 of the 547,745 outside claims from 1986 on (13.1%; 12.5% of outside dollars) fall inside an in-state flood window while their own county wasn't designated. In the 1990s it's 19.4%.
- **Independent check:** `03_designation_gaps.sql` computes this without `match_status`, and its counts match the production column exactly.
- **Orleans:** its biggest event, 1995-05-08 (11,863 claims, $137M), is now `outside_state_declared` under DR-1049.

**Coverage gaps** (`04_designation_coverage_gaps.sql`, 8.9 s): counties with ≥ 1,000 claims and 10 or more years without any designation record, from 1978 to today.
- There are 169 gaps in 155 counties, and none runs up to today.
- **Orleans** dominates: no record from 1978-01-01 to 1998-09-23 (20.7 years), with 39,893 claims in the gap ($295M), 14,437 of them state-declared. It's the only gap with more than 1,000 state-declared claims.
- **Other gaps with more than 1,000 claims inside** (mostly undeclared):

  | county | gap | claims in gap | of which state-declared |
  |---|---|--:|--:|
  | Charleston, SC | 1978–1989 | 5,130 | 0 |
  | Galveston, TX | 1983–1994 | 3,809 | 409 |
  | Horry, SC | 1978–1989 | 2,034 | 0 |
  | Chautauqua, NY | 1978–1993 | 1,383 | 2 |
  | Montgomery, PA | 1978–1993 | 1,117 | 31 |
  | Travis, TX | 1978–1991 | 1,067 | 29 |
  | Monroe, MI | 1982–1999 | 1,015 | 1 |
  | Beaufort, SC | 1978–1999 | 1,013 | 51 |
  | Worcester, MD | 1978–1993 | 1,008 | 6 |

- Most of these gaps overlap the pre-1986 years with unreliable incident dates, and a long gap can just be a quiet decade.
- This is a report only; nothing fills the gaps.

## Top undeclared events (website default: `outside_undeclared`, 1986+)
| county | loss date | claims | paid $M | avg $ | nearest county flood declaration | gap days |
|---|---|--:|--:|--:|---|--:|
| Harris, TX | 2009-04-28 | 2,825 | 108.50 | 38,409 | 1791 Hurricane Ike | 208 |
| Galveston, TX | 1989-08-01 | 1,983 | 24.62 | 12,415 | 1041 Severe Thunderstorms and Flooding | 1,900 |
| Harris, TX | 2006-06-19 | 1,470 | 36.92 | 25,115 | 1606 Hurricane Rita | 248 |
| Orleans, LA | 1991-06-10 | 1,455 | 11.97 | 8,227 | 1246 Hurricane Georges/TS Frances | 2,648 |
| Jefferson, LA | 1988-04-02 | 1,362 | 6.74 | 4,945 | 849 Heavy Rains & Flooding | 584 |
| Harris, TX | 2003-11-17 | 1,328 | 30.77 | 23,171 | 1439 Severe Storms, Tornadoes and Flooding | 367 |
| Nassau, NY | 2005-10-14 | 1,301 | 7.76 | 5,967 | 3262 Hurricane Katrina Evacuation | 13 |
| Harris, TX | 1989-08-01 | 1,222 | 5.98 | 4,892 | 836 Tropical Storm Allison | 25 |
| Suffolk, NY | 1991-10-30 | 1,201 | 14.60 | 12,154 | 918 Hurricane Bob | 72 |
| Chatham, GA | 1999-06-29 | 1,059 | 16.43 | 15,511 | 3144 Hurricane Floyd Emergency Declarations | 77 |
| Orleans, LA | 1990-05-13 | 983 | 5.74 | 5,842 | 1246 Hurricane Georges/TS Frances | 3,041 |
| Orleans, LA | 1988-04-02 | 964 | 3.72 | 3,864 | 1246 Hurricane Georges/TS Frances | 3,812 |
| Nassau, NY | 2011-08-14 | 910 | 7.34 | 8,068 | 3328 Hurricane Irene | 11 |
| Harris, TX | 2009-04-18 | 885 | 14.56 | 16,451 | 1791 Hurricane Ike | 198 |
| Jefferson, LA | 1990-05-13 | 882 | 3.83 | 4,345 | 849 Heavy Rains & Flooding | 185 |

Orleans 1991–1990 and 1988 fall inside its 1978–1998 designation gap, but no flood declaration was active anywhere in Louisiana on those dates, so they stay undeclared.

*Correction to the paragraph above:* the Orleans events on 1991-06-10, 1990-05-13 and 1988-04-02 fall inside its 1978–1998 designation gap. No flood declaration was active anywhere in Louisiana on those dates, so they stay `outside_undeclared`. Since V007 they are also flagged `in_designation_gap`.

## Final numbers after V007 (2026-11-30): these supersede the tables above
**Evacuation exclusion (V007):**
- **What was wrong:** the 41 Hurricane Katrina host-state evacuation EMs (2005, e.g. EM-3262 NY) are typed Hurricane, so V005 made them flood-relevant, and they matched 1,396 claims.
- **Rule:** a title matching `\mevacuat` is now not flood-relevant (`excluded_title`). The exclusion overrides both the incident-type and the title inclusion.
- **Effect:**
  - 637 claims re-matched to another declaration (mostly Hurricane Rita EMs);
  - 207 became `outside_state_declared` and 552 `outside_undeclared`;
  - matched fell from 1,811,510 to 1,810,751.
- **Kept:** the 43 pre-landfall hurricane EMs without an in-state DR (3,707 matched claims), by decision.
- **Query:** `analytics/headline/05_evacuation_declarations.sql`.

**National results** (production `mv_outside_state_period`, transform run 34)

| period | claims | matched | outside, state declared | outside, undeclared | no county | upper claims % | lower claims % | upper $ % | lower $ % |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| 1986-89 | 97,856 | 44,402 | 3,144 | 45,011 | 5,299 | 52.03 | 48.63 | 26.10 | 24.44 |
| 1990s | 529,694 | 356,742 | 32,152 | 133,452 | 7,348 | 31.70 | 25.55 | 18.73 | 14.47 |
| 2000s | 705,871 | 571,229 | 14,334 | 117,080 | 3,228 | 18.70 | 16.66 | 5.67 | 5.14 |
| 2010s | 696,618 | 556,787 | 15,783 | 121,393 | 2,655 | 19.77 | 17.49 | 6.64 | 5.83 |
| 2020-26 | 288,265 | 221,651 | 6,561 | 59,594 | 459 | 22.99 | 20.71 | 8.25 | 7.52 |
| **ALL** | **2,318,304** | **1,750,811** | **71,974** | **476,530** | **18,989** | **23.86** | **20.72** | **7.78** | **6.81** |

**Notes on the final numbers:**
- Rounded to one decimal, the upper claims share is now **23.9%** (it was 23.8%); the other headline shares round the same as before (20.7%, 7.8%, 6.8%). Only the 2000s changed.
- Outside dollars: $850.0M state-declared and $5,959.1M undeclared.

**Designation gaps (V007):**
- `mart.v_designation_gaps` is the single definition: counties with ≥ 1,000 claims and 10 or more years without designation records, 1978 to today.
- It finds 169 gaps in 155 counties.
- Flagged with `in_designation_gap`: 1,967 county-years in `mv_county_year_flood` and 924 of the 10,101 events in `mv_undeclared_flood_events`. Orleans 1988-04-02, 1990-05-13 and 1991-06-10 are among them.
- The full list is in `analytics/headline/results/04_designation_coverage_gaps.csv`.

**PR:** [#2](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/2), "Phase 2 analytics: headline, website marts, match refinements". It's open; don't merge until reviewed.

Rules and judgment calls are collected in [Methodology](methodology.md).

## Merged (2026-11-30)
- **PR #2:** merged into `main` as `c7cc1ed`, after V008, which made the gap flags fast again: transform 5m53s, every MV refresh 6.2 s or less, contents byte-identical.
- **Branch:** `analytics/headline` is deleted.
- **Numbers:** the final numbers above (after V007) stand.
