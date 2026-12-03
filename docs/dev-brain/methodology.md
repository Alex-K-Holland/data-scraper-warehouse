---
title: "Methodology"
snapshot: 2026-12-02
source: Obsidian vault, dev-brain/02-Projects/data-scraper-warehouse/Methodology.md
---

# Methodology

Every rule and judgment call behind the headline and the website marts, collected in one place. The website's methodology page will be drafted from this note. Status as of 2026-11-30: V001–V007 are applied to `dw`, and the code is in [PR #2](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/2).

**Detail notes:**
- [Match Audit 2026-11-30](match-audit-2026-11-30.md) — why matching changed;
- [Flood-Relevant Matching Fix](flood-relevant-matching-fix.md) — the rule and the incident-date analysis;
- [Headline - Payouts Outside Declared Flood Disasters](headline-payouts-outside-declared-flood-disasters.md) — numbers and checks;
- [Website Marts](website-marts.md) — views and grains.

The authoritative technical definitions are in the repo, in `docs/architecture.md`.

## 1. Data
- **Sources:** OpenFEMA **DisasterDeclarationsSummaries** v2 (one record per declaration × designated area) and **NfipClaims** v3 (one record per NFIP claim; the older v2 `FimaNfipClaims` endpoint is retired). Both are loaded nightly; claims are reloaded in full monthly.
- **Snapshot:** 2,731,064 claims, $89,990,038,937.60 paid, loss years 1978–2026.
- **Payout:** `total_paid` = building + contents + ICC (Increased Cost of Compliance). It's **gross**: amounts paid, not net of recoveries.
- **Dollars:** **nominal**, with no inflation adjustment. *(Judgment call.)*
- **Claim location:** the claim's county (5-digit FIPS).
  - Claims with no county go to their state's statewide row.
  - Claims with an unresolvable state go to an Unknown member (`00000`).
  - Both kinds are **no_county**: they're never matched and are reported separately (0.8% of claims from 1986 on).
- **Period:** each claim is placed in time by its **loss date**.

## 2. Which declarations count as flood disasters ("flood-relevant")
A declaration is flood-relevant if all three of these hold:
1. **Type is DR or EM:** a Major Disaster or an Emergency. Fire Management (FM) never counts.
2. **And either:**
   - its **incident type** is flagged in the reference table: Flood, Hurricane, Severe Storm, Coastal Storm, Tropical Storm, Tropical Depression, Typhoon, Dam/Levee Break, Mud/Landslide, Tsunami. Of the 28 FEMA incident types, these 10 are flagged. A new FEMA type stops the pipeline until someone classifies it.
   - or its **title** names a flood hazard (case-insensitive, whole words): flood(s/ing), mudslide(s), mudflow(s), debris flow(s), landslide(s), storm surge, levee(s), dam break/failure, tsunami, tidal, seismic (sea) wave(s), ice jam(s), snow melt / snowmelt, coastal storm(s), typhoon(s), hurricane(s), tropical storm(s).
3. **And its title doesn't match "evacuat…"** (V007). Host-state evacuation declarations are excluded even when the type or title would include them. These are the 41 Hurricane Katrina evacuation EMs of 2005, which had matched 1,396 claims, some in states the storm never reached.

**Judgment calls:**
- "Heavy rain(s)" is **not** a flood term.
- Declarations with mixed hazards are **included** whenever FEMA named flooding: for example "Severe Storms, Tornadoes, and Flooding", winter storms "and Flooding", and post-wildfire debris flows.
- **Pre-landfall hurricane/tropical-storm EMs** that have no DR in the same state are **kept**: 43 EMs, 3,707 matched claims. They're legitimate emergency declarations, even though some storms turned away.
- COVID-19 (Biological) declarations are not flood-relevant. Before 2026-11-30 they captured 146,509 claims, because their incident periods run to 2023-05-11.

## 3. Matching a claim to a declaration
- A claim **matches** a flood-relevant declaration that designates the claim's **county**, where the loss date falls inside the incident window: **begin to end, inclusive**. If FEMA gives no end date, the window is **begin + 30 days**.
- **If several declarations qualify:** prefer DR over EM, then the earliest declared, then the lowest disaster number.
- **Statewide designations don't match county claims**, because statewide rows include tribal areas.

## 4. Claim status (`match_status`)
| status | meaning |
|---|---|
| matched | as in section 3 |
| outside_state_declared | no county match, but a flood-relevant DR/EM declared **in the same state** (any area, statewide included) was active on the loss date. That declaration is chosen with the same tiebreak. It is either a county FEMA didn't designate, or a gap in FEMA's designation records. |
| outside_undeclared | no flood declaration was active anywhere in the state |
| no_county | no county, so no state check either |

## 5. The headline
- **Upper share** = (outside_state_declared + outside_undeclared) / (matched + both outside).
- **Lower share** = outside_undeclared / the same denominator.
- Both are reported for claims and for dollars.
- no_county claims are excluded from both, and their share is reported separately.
- **Periods** are by loss date: 1986-89, 1990s, 2000s, 2010s, 2020-26.

**Results (2026-11-30, 1986+):**
- **upper bound:** 23.86% of claims, 7.78% of dollars;
- **lower bound:** 20.72% of claims, 6.81% of dollars.
- **Bases:** 2,299,315 claims that can be placed in a county (matched + both outside groups), and **$87.5 billion** ($87,518,473,227) paid on those same claims.
  - That's `paid_matched + paid_outside_state_declared + paid_outside_undeclared` of the ALL/ALL row.
  - It is not `paid_total` ($87.7 billion), which adds $222 million paid on the 18,989 no-county claims.
  - The website's lead sentence uses this base (PR #9, 2026-12-01).

**Presentation:** show the claims share and the dollar share together. Outside claims are mostly small, about $12.5k on average against about $46k for matched claims.

## 6. Cutoff: loss year 1986
- **Why:** FEMA's early records give the incident begin date as the declaration date, with zero-day windows that can't contain the flood. This holds for 86–100% of flood declarations through 1982 and 26–45% in 1983–85.
- **From 1986 the pattern disappears:** 0% of the flood declarations of 1986–91 are same-day.
  - Later years show only occasional same-day declarations: at most 11% in any year (2005: 6 of 56, mostly Katrina and Dennis) and 2.5% since 1986 (52 of 2,096).
  - Almost all are hurricane or typhoon declarations made as the storm arrived, with incident periods lasting several days. They're genuine same-day declarations, not the early recording practice.
  - Source: `core.dim_disaster` (`is_flood_relevant`, DR/EM, `incident_begin_date = declaration_date`), checked 2026-12-01. `analytics/diagnostics/08_incident_date_reliability.sql` covers only 1970–2000; its 9.3% maximum (1999) is the maximum within that range only.
  - Website: Methodology §6 (PR #9).
- **Effect on the headline:** it uses loss years **1986+**. The **412,760** earlier claims ($2,249,165,223.59, of which 59,940 matched) are excluded and disclosed.
- **Effect on other marts:** county, year and event marts keep every year and mark rows with `is_reliable_period` (year ≥ 1986).

## 7. Designation gaps
- **Definition:** a county with **≥ 1,000 claims** that has **≥ 10 years** between 1978-01-01 and today with **no FEMA designation record** of any kind. The definition lives in one place, `mart.v_designation_gaps`.
- **Scale:** 169 gaps in 155 counties.
- **Main case:** Orleans Parish, LA has no record from 1978-01-01 to 1998-09-23. The May 1995 flood (DR-1049) designates neighbouring parishes but not Orleans, so 11,863 Orleans claims from 1995-05-08 count as outside_state_declared.
- **Treatment:** gaps are **flagged** (`in_designation_gap`) and not filled. A long gap can also be a quiet decade.

## 8. Sensitivity and robustness
- **Window padding:** extending every incident window by ±7 days would lower the headline from 23.8% to 22.8% of claims and from 7.8% to 7.4% of dollars. 79% of outside claims are more than 90 days from any flood window in their county. This is a footnote only; the rule is unchanged.
- **Evacuation exclusion:** removing the evacuation EMs moved the national shares by at most 0.04 points.

## 9. Presentation rules (website)
- **Small cells:** state × period cells with **fewer than 100 claims** are greyed (`is_small_cell`; 35 cells).
- **Footnote PR:** 62% of Puerto Rico's claims have no county.
- **Empty cells:** where a cell has no outside claims, the outside dollars and dollar share show **0%**, not "n/a".
- **Events list:** "Undeclared flood events" are groups of **≥ 10 outside claims** in one county on one day. By default the list shows `outside_undeclared` and 1986+ only; designation-gap events are flagged.
- **Freshness:** shown from `mart.v_data_freshness` (last FEMA refresh, last ingest, last transform).

## 10. Known limitations
- FEMA's designation records are incomplete for some counties and decades (section 7).
- Early incident dates are unreliable (section 6).
- Incident windows are FEMA's, not the hydrological event. A claim a few days outside a window counts as outside (section 8).
- Dollars are nominal and gross.
- Claims without a county can't be placed.

---
*Status update 2026-11-30:* V001–V008 are applied, and PR #2 is merged into `main` (`c7cc1ed`) and deployed. V008 only changed how the designation-gap flags are computed (performance); none of the rules above changed.
