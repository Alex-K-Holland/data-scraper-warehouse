---
title: "Website Marts"
snapshot: 2026-12-02
source: Obsidian vault, dev-brain/02-Projects/data-scraper-warehouse/Website Marts.md
---

# Website Marts

Phase 2, 2026-11-30. Builds on [Headline - Payouts Outside Declared Flood Disasters](headline-payouts-outside-declared-flood-disasters.md). Rules: [Methodology](methodology.md). Back to [tasks](tasks.md).

**Status: deployed, verified and merged (2026-11-30).**
- **Production:** V006–V008 are applied. CT 220 runs `main` at `c7cc1ed`, whose code is identical to `ea4ba60`. Latest transform: run 35.
- **Code:** [PR #2](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/2) merged with a merge commit, `c7cc1ed` (parents `3f1d72a` + `ea4ba60`). Branch `analytics/headline` is deleted locally and on origin.
- **Docs:** authoritative definitions are in the repo, `docs/architecture.md` → Database → `mart`, and Claim -> disaster match.

## Shared definitions
- **match_status** (`core.fct_nfip_claim`, V006):

  | status | meaning |
  |---|---|
  | `matched` | a flood-relevant DR/EM designating the county covers the loss date |
  | `outside_state_declared` | a flood-relevant DR/EM declared elsewhere in the same state was active (`state_disaster_key`) |
  | `outside_undeclared` | no flood declaration was active anywhere in the state |
  | `no_county` | statewide `000` location or Unknown `00000`; no state check |

- **Flood-relevant** excludes titles matching `\mevacuat` (V007, `excluded_title`).
- **upper** outside share = both outside statuses / (matched + both outside). **lower** = `outside_undeclared` / the same denominator.
- **Periods** by loss date: 1986-89, 1990s, 2000s, 2010s, 2020-26. Loss years before 1986 are flagged `is_reliable_period = false`.
- **Designation gap:** defined once in `v_designation_gaps` (counties with ≥ 1,000 claims and 10 or more years without designation records, 1978 to today). A date is in the gap if `gap_start < date < gap_end`. Since V008 each MV reads the view once (`WITH g AS MATERIALIZED`) and `LEFT JOIN`s on it.

## Final view list
| object | kind | grain | contents | rows (2026-11-30, run 35) |
|---|---|---|---|--:|
| `mv_outside_state_period` | MV | state × period + `ALL` rollups (1986+) | Counts: `claims`, `matched`, `outside_state_declared`, `outside_undeclared`, `no_county`. Shares: `pct_outside_upper/lower_claims`, `pct_outside_upper/lower_paid`, `pct_no_county`, `is_small_cell` (< 100). Dollars: `paid_*` per status and total; `avg_paid_*`. | 342 |
| `mv_county_year_flood` | MV | fips5 × year | All years. `is_reliable_period`, `in_designation_gap` (any day of the year in a gap), counts and `paid_*` per status, `flood_declarations`. `000`/`00000` excluded. | 75,283 (1,967 in a gap) |
| `mv_disaster_county_claims` | MV | disaster_number × fips5 | Matched claims: `claims`, `paid`. | 15,147 |
| `mv_undeclared_flood_events` | MV | fips5 × loss_date | Groups of ≥ 10 outside claims. Columns: `match_status`, `is_reliable_period`, `in_designation_gap`, `claims`, `paid`, `avg_paid`, `state_disaster_number`/`_title`, and the nearest county flood declaration with `gap_days`. **Website default: `outside_undeclared` AND `is_reliable_period`.** | 10,101 (924 in a gap) |
| `v_designation_gaps` | view (V007) | fips5 × gap | `claims_all_years`, `gap_start`, `gap_end`, `open_ended`, `gap_years`. The single gap definition. | 169 gaps / 155 counties |
| `v_disaster_claims` | view (V002) | declaration | Plus `is_flood_relevant`, `flood_relevance_reason` (incl. `excluded_title`), `incident_begin_date`, `incident_end_date`. | = `dim_disaster` |
| `v_state_incident_types` | view (V002) | state × incident type | unchanged | |
| `v_data_freshness` | view | OpenFEMA dataset | Last successful ingest and transform, FEMA `lastRefresh`, record counts. Runs with owner rights. | 2 |
| ~~`v_county_year_summary`~~ | dropped (V006) | | | |

After V007, `mv_county_year_flood` has 75,283 rows, down from 76,567: counties designated only by evacuation EMs lost their 2005 declaration rows. `mv_disaster_county_claims` has 15,147, down from 15,397.

**Indexes:**
- Each MV has a unique index, so it can refresh `CONCURRENTLY`: (state, period), (fips5, year), (disaster_number, fips5), (fips5, loss_date).
- Additional indexes:
  - `mv_county_year_flood`: (state_code, year), (year).
  - `mv_disaster_county_claims`: fips5, state_code.
  - `mv_undeclared_flood_events`: (state_code, loss_year), loss_year, nearest_disaster_number, state_disaster_number.

**Grants:**
- `analyst_ro` gets SELECT on all 8 mart objects.
- `etl_writer` gets USAGE on `mart` and MAINTAIN (PG 17) on the 4 MVs, and no SELECT. V007 and V008 re-granted on the MVs they recreated.

**Refresh:** the transform's last step, `CONCURRENTLY`, one transaction per MV. Seconds per MV are logged in `meta.etl_runs.params.mart_refresh_s`. It runs on every real transform, including `--force`.

## Performance fix (V008, 2026-11-30)
V007's correlated `EXISTS` on `v_designation_gaps` re-ran the view per row. V008 recreates both MVs to read it once (`WITH g AS MATERIALIZED`) with a `LEFT JOIN`.

| | run 33 (before V007) | run 34 (V007) | run 35 (V008) |
|---|--:|--:|--:|
| `mv_county_year_flood` refresh | 4.3 s | 401.2 s | **6.2 s** |
| `mv_undeclared_flood_events` refresh | 2.4 s | 67.0 s | **3.6 s** |
| `mv_outside_state_period` refresh | 3.8 s | 3.8 s | 3.8 s |
| `mv_disaster_county_claims` refresh | 1.9 s | 1.9 s | 1.9 s |
| whole transform (`--force`) | 5m58s | 16m37s | **5m53s** |
| migration apply | V006 2m08s | V007 7m57s | V008 9 s |

**Identical contents:**
- **Dry run:** the new definitions, built as `analyst_ro` into temp tables, gave `EXCEPT ALL` empty both ways against the V007 MVs.
- **After the deploy:** md5 fingerprints over the full contents of all four MVs are byte-identical to before. That covers row counts, in-gap counts (1,967 / 924) and the claim and $ sums.
- **Prod checks:** `tests/test_marts_prod.py` passes 8/8, so the national shares are unchanged.

## Deploy and verification log
**V006** (run 33):
- Applied in 2m08s, including the backfill of `match_status`.
- `04` changed 0 rows, so the backfill equals the transform.
- Prod checks: 6/6 pass, after the empty-cell NULL-vs-0 decision (keep 0).

**V007:**
1. Applied in 7m57s.
2. Deployed `4c1a329`.
3. Transform **run 34 success**: 41 declarations re-flagged `excluded_title`, and 1,396 claims re-matched.

V007 checks, 8/8 pass:

| check | result |
|---|---|
| run success + MV refreshes logged | run 34 ✅ |
| fct count / $ | 2,731,064 / $89,990,038,937.60 ✅ |
| national upper / lower (claims; $) | 23.86 / 20.72; 7.78 / 6.81 = dry run ✅ |
| claims pointing to an evacuation declaration | 0 ✅ |
| match_status | 1,810,751 + 62,426 + 78,505 + 779,382 = 2,731,064 ✅ |
| MVs reconcile; upper equals the `01` query | ✅ |
| Orleans 1988-04-02 / 1990-05-13 / 1991-06-10 `in_designation_gap` | ✅ |
| privileges | ✅ |

**V008** (run 35, see above).

**Merge:**
- PR #2 merged as `c7cc1ed`. `main` was redeployed without `--force`: its tree equals the running `ea4ba60`, all 50 files are hash-identical, the wrapper is unchanged and `--help` works.

**Rollback:**
1. Redeploy `3f1d72a`.
2. Drop the four MVs, `v_data_freshness` and `v_designation_gaps`, and recreate `v_county_year_summary` from V004.
3. Drop `match_status`, `state_disaster_key` and their constraints and index.

The old transform would fail on the NOT NULL `match_status` if you only did step 1. V007's widened `dim_disaster` CHECKs accept what the old transform writes.
