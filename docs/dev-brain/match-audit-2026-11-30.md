---
title: "Match Audit 2026-11-30"
snapshot: 2026-12-02
source: Obsidian vault, dev-brain/02-Projects/data-scraper-warehouse/Match Audit 2026-11-30.md
---

# Match Audit 2026-11-30

Phase 2 (analytics) kickoff. Back to [tasks](tasks.md).

## Purpose
Before writing the headline query (share of NFIP payouts outside declared disasters), check the quality of the claim → disaster match. The suspicion is that `04_fct_nfip_claim.sql` matches claims against **all** declaration and incident types. That would let 2020–2023 claims attach to COVID-19 (Biological) DRs, let Fire, drought and other types create false matches, and let the tiebreak (DR, then earliest declared) **displace** real flood DRs. For that reason the "after" numbers are re-matched from `fct_disaster_area`, not obtained by filtering the stored `disaster_key`.

Read-only. Ran as `analyst_ro` against `dw`. Queries are in the repo at `analytics/diagnostics/01–04_*.sql` (branch `analytics/match-audit`, commit `7483f65`, pushed to origin 2026-11-30; no PR yet). Q3 ran with `work_mem = 256MB`. Timings: Q1 1.2 s, Q2 4 ms, Q3 19.8 s, Q4 1.9 s.

Agreed headline definitions (for reference): DR + EM only (no FM); water-related incident types only; payout = building + contents + ICC, nominal; decade by loss date; three buckets (matched / county but no covering declaration / no county); report claim share and dollar share.

Water list used in Q3: Flood, Hurricane, Severe Storm, Coastal Storm, Tropical Storm, Typhoon, Dam/Levee Break, Mud/Landslide, Tsunami.

## Results

### Q1: current matches by declaration and incident type
1,855,730 matched claims, $82,042.9M.

| decl | incident_type | claims | paid $M | % of matched |
|---|---|--:|--:|--:|
| DR | Hurricane | 1,053,376 | 55,680.3 | 56.76 |
| DR | Severe Storm | 292,976 | 6,620.4 | 15.79 |
| DR | Flood | 266,167 | 8,534.0 | 14.34 |
| DR | Biological | 146,509 | 8,486.4 | 7.89 |
| DR | Coastal Storm | 51,282 | 1,271.7 | 2.76 |
| EM | Hurricane | 14,605 | 589.6 | 0.79 |
| DR | Tornado | 13,583 | 264.5 | 0.73 |
| DR | Tropical Storm | 5,955 | 410.9 | 0.32 |
| EM | Snowstorm | 4,228 | 27.8 | 0.23 |
| DR | Fire | 1,380 | 37.2 | 0.07 |
| DR | Snowstorm | 1,089 | 10.2 | 0.06 |
| EM | Tropical Storm | 707 | 18.0 | 0.04 |
| EM | Severe Storm | 622 | 5.8 | 0.03 |
| EM | Fire | 567 | 6.0 | 0.03 |
| EM | Other | 481 | 5.1 | 0.03 |
| EM | Flood | 463 | 14.6 | 0.02 |
| DR | Tropical Depression | 287 | 30.8 | 0.02 |
| FM | Fire | 284 | 2.1 | 0.02 |
| DR | Volcanic Eruption | 253 | 3.0 | 0.01 |
| DR | Freezing | 152 | 0.7 | 0.01 |
| DR | Severe Ice Storm | 138 | 0.7 | 0.01 |
| DR | Tsunami | 135 | 10.6 | 0.01 |
| DR | Typhoon | 113 | 1.7 | 0.01 |
| EM | Coastal Storm | 112 | 4.3 | 0.01 |
| DR | Mud/Landslide | 85 | 5.2 | 0.00 |
| DR | Earthquake | 85 | 0.3 | 0.00 |
| EM | Drought | 53 | 0.2 | 0.00 |
| DR | Winter Storm | 12 | 0.2 | 0.00 |
| EM | Toxic Substances | 9 | 0.1 | 0.00 |
| EM | Severe Ice Storm | 8 | 0.0 | 0.00 |
| DR | Dam/Levee Break | 6 | 0.6 | 0.00 |
| EM | Winter Storm | 4 | 0.0 | 0.00 |
| DR | Fishing Losses | 2 | 0.0 | 0.00 |
| EM | Tornado | 1 | 0.0 | 0.00 |
| EM | Chemical | 1 | 0.0 | 0.00 |

Rolled up (supplementary read-only query, same join):

| bucket | claims | paid $M | % claims | % paid |
|---|--:|--:|--:|--:|
| Water list, DR/EM | 1,686,604 | 73,167.6 | 90.89 | 89.18 |
| Biological, DR/EM | 146,509 | 8,486.4 | 7.89 | 10.34 |
| Other non-water, DR/EM | 22,333 | 386.8 | 1.20 | 0.47 |
| FM (all Fire) | 284 | 2.1 | 0.02 | 0.00 |

### Q2: every incident type in `dim_disaster` (full)

| incident_type | declarations | DR | EM | FM | first_decl | last_decl |
|---|--:|--:|--:|--:|---|---|
| Fire | 1,787 | 82 | 27 | 1,678 | 1953-07-02 | 2026-10-16 |
| Severe Storm | 1,147 | 1,106 | 41 | 0 | 1956-04-24 | 2026-10-07 |
| Flood | 932 | 890 | 42 | 0 | 1953-05-29 | 2026-11-26 |
| Hurricane | 458 | 280 | 178 | 0 | 1954-09-02 | 2026-10-27 |
| Tornado | 183 | 164 | 19 | 0 | 1953-05-02 | 2026-10-07 |
| Snowstorm | 171 | 76 | 95 | 0 | 1964-12-18 | 2023-03-15 |
| Biological | 167 | 59 | 108 | 0 | 2020-03-13 | 2021-03-28 |
| Severe Ice Storm | 75 | 61 | 14 | 0 | 1968-02-10 | 2025-07-22 |
| Typhoon | 62 | 57 | 5 | 0 | 1962-11-12 | 2026-10-07 |
| Drought | 46 | 10 | 36 | 0 | 1963-11-27 | 2007-07-31 |
| Tropical Storm | 45 | 18 | 27 | 0 | 2022-11-08 | 2026-10-17 |
| Earthquake | 37 | 34 | 3 | 0 | 1954-07-14 | 2026-09-01 |
| Winter Storm | 36 | 22 | 14 | 0 | 2022-11-20 | 2026-06-30 |
| Other | 36 | 10 | 26 | 0 | 1953-10-30 | 2026-10-17 |
| Coastal Storm | 31 | 20 | 11 | 0 | 1972-03-18 | 2022-03-15 |
| Freezing | 18 | 18 | 0 | 0 | 1971-03-15 | 2013-03-05 |
| Mud/Landslide | 13 | 12 | 1 | 0 | 1973-06-04 | 2024-11-13 |
| Toxic Substances | 8 | 3 | 5 | 0 | 1962-10-10 | 2016-01-16 |
| Fishing Losses | 6 | 5 | 1 | 0 | 1972-09-28 | 1994-09-13 |
| Dam/Levee Break | 6 | 4 | 2 | 0 | 1963-12-21 | 2020-07-09 |
| Volcanic Eruption | 6 | 6 | 0 | 0 | 1955-04-01 | 2018-05-11 |
| Straight-Line Winds | 6 | 6 | 0 | 0 | 2024-08-23 | 2026-05-29 |
| Human Cause | 4 | 2 | 2 | 0 | 1980-05-06 | 1995-04-26 |
| Tsunami | 3 | 3 | 0 | 0 | 2011-03-25 | 2011-04-18 |
| Chemical | 2 | 0 | 2 | 0 | 2014-01-10 | 2026-05-25 |
| Terrorist | 2 | 1 | 1 | 0 | 2001-09-21 | 2013-04-17 |
| Explosion | 1 | 0 | 1 | 0 | 2026-11-24 | 2026-11-24 |
| Tropical Depression | 1 | 1 | 0 | 0 | 2025-09-11 | 2025-09-11 |

### Q3: match rate under each rule, re-matched from `fct_disaster_area` (full)
Percentages are of **all** claims in the period (county-less claims included in the denominator).

| period | claims | county_claims | matched_current | matched_rematch_all | matched_excl_bio | matched_water_dr_em | pct_current | pct_excl_bio | pct_water | pct_paid_current | pct_paid_water |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| 1970s | 123,272 | 112,775 | 2,544 | 2,544 | 2,544 | 2,405 | 2.1 | 2.1 | 2.0 | 3.1 | 3.1 |
| 1980s | 387,344 | 349,105 | 102,189 | 102,189 | 102,189 | 101,075 | 26.4 | 26.4 | 26.1 | 44.9 | 44.5 |
| 1990s | 529,694 | 522,346 | 361,967 | 361,967 | 361,967 | 344,605 | 68.3 | 68.3 | 65.1 | 80.9 | 76.7 |
| 2000s | 705,871 | 702,643 | 573,739 | 573,739 | 573,739 | 571,162 | 81.3 | 81.3 | 80.9 | 94.3 | 94.2 |
| 2010s | 696,618 | 693,963 | 557,050 | 557,050 | 557,050 | 556,280 | 80.0 | 80.0 | 79.9 | 93.2 | 93.1 |
| 2020 | 33,185 | 33,010 | 32,700 | 32,700 | 17,704 | 17,686 | 98.5 | 53.3 | 53.3 | 99.0 | 62.3 |
| 2021 | 46,699 | 46,617 | 46,617 | 46,617 | 34,781 | 33,458 | 99.8 | 74.5 | 71.6 | 99.8 | 85.6 |
| 2022 | 60,273 | 60,151 | 60,151 | 60,151 | 53,158 | 53,099 | 99.8 | 88.2 | 88.1 | 99.9 | 97.1 |
| 2023 | 21,694 | 21,671 | 15,548 | 15,548 | 13,517 | 13,452 | 71.7 | 62.3 | 62.0 | 85.0 | 81.1 |
| 2024-26 | 126,414 | 126,357 | 103,225 | 103,225 | 103,225 | 102,738 | 81.7 | 81.7 | 81.3 | 93.5 | 93.1 |
| **total** | 2,731,064 | 2,668,638 | 1,855,730 | 1,855,730 | 1,819,874 | 1,795,960 | 67.9 | 66.6 | 65.8 | 91.2 | 89.8 |

There is no `no loss date` row, so every claim's loss date resolves in `dim_date`. No claims predate the 1970s.

### Q4: payout reconciliation

| total_paid | components (bldg + contents + ICC) | mismatched rows |
|--:|--:|--:|
| $89,990,038,937.60 | $89,990,038,937.60 | 0 |

## Findings
- **The re-match reproduces the stored match exactly.** `matched_rematch_all` = `matched_current` = 1,855,730 in total and in every period. There is no begin + 30 boundary difference: the transform and Q3 use the same inclusive `BETWEEN incident_begin_date AND coalesce(incident_end_date, incident_begin_date + 30)`. The transform's `DISTINCT` over `fct_disaster_area` and its per-(county, date) dedup don't change which claims have a candidate. So Q3's re-match is a valid baseline for the "after" rules.
- **Wrong-type matches today.** Biological: 146,509 claims, $8,486.4M (7.89% of matched claims, 10.34% of matched dollars), all on DRs. FM: 284 claims, $2.1M (all Fire). Other non-water DR/EM types: 22,333 claims, $386.8M. The largest are Tornado (13,584), Snowstorm (5,317), Fire DR/EM (1,947), EM Other (481), Tropical Depression (287), Volcanic Eruption (253). Altogether 168,793 claims (9.1%) and $8,875.3M (10.8% of matched $) sit on declarations outside the water DR/EM list.
- **Displacement is real.** Of the 146,509 claims attached to Biological, only 35,856 had *no* other candidate (current − excl_bio). The other **110,653 had a non-Biological declaration that lost the tiebreak** to the COVID DR. Filtering the stored `disaster_key` would wrongly count those as unmatched.
- **COVID inflates 2020–2023.** All Biological incident periods end 2023-05-11, which is why 2020–2022 show ~99–100% current match and why 2023 drops to 71.7%. Across 2020–2023 (161,851 claims): current **95.8%**, excluding Biological **73.6%**, water-only DR/EM **72.7%**. By year (claims / $), current → water-only: 2020 98.5 → 53.3% / 99.0 → 62.3%; 2021 99.8 → 71.6% / 99.8 → 85.6%; 2022 99.8 → 88.1% / 99.9 → 97.1%; 2023 71.7 → 62.0% / 85.0 → 81.1%.
- **All periods, water-only DR/EM:** 1,795,960 claims (65.8%) vs 1,855,730 (67.9%) now, i.e. 59,770 fewer matches. Dollar share 89.8% vs 91.2%. Outside 2020–23 the change is small, except the 1990s (68.3 → 65.1% of claims, 80.9 → 76.7% of $).
- **Incident-type strings to decide on (not decided here):**
  - All nine strings on the water list appear verbatim in Q2. No spelling variants found: only one `Severe Storm` spelling, and no `Severe Storm(s)`.
  - `Tropical Depression`: not on the list. 1 DR (2025-09-11); 287 matched claims, $30.8M currently.
  - `Other`: 10 DR + 26 EM, contents unknown; 481 matched claims (EM), $5.1M.
  - `Straight-Line Winds`: 6 DR (2024–26); no current matches.
  - `Snowstorm` (5,317 claims, $38.0M), `Winter Storm` (16), `Severe Ice Storm` (146), `Freezing` (152): could be nor'easter coastal flooding or ice-jam floods.
  - `Tornado`: 13,584 claims, $264.5M; often declared alongside storm flooding.
  - Vocabulary shift: `Tropical Storm` and `Winter Storm` first appear in late 2022 (2022-11-08 / 2022-11-20). Earlier tropical storms are presumably filed under Hurricane, Severe Storm or Flood, so any list should be checked against both eras.
- **Payout reconciles.** `sum(total_paid)` = components = $89,990,038,937.60, with 0 mismatched rows. This holds by construction: `total_paid` is a generated column (V001) defined as exactly coalesce(building) + coalesce(contents) + coalesce(ICC). Amounts are gross, not net of recoveries (per `04_fct_nfip_claim.sql`).
- Caveat: `analyst_ro` can't read `meta`, so I didn't check `etl_runs` for a transform newer than the one that produced the 1,855,730 figure. The total matches the expected value, so the facts are consistent with it.

## Follow-up
- Decision and fix: [Flood-Relevant Matching Fix](flood-relevant-matching-fix.md) (flood-relevant DR/EM by type + title; branch `fix/flood-relevant-matching`).
