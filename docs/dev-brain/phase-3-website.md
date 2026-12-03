---
title: "Phase 3 - Website"
snapshot: 2026-12-02
source: Obsidian vault, dev-brain/02-Projects/data-scraper-warehouse/Phase 3 - Website.md
---

# Phase 3 - Website

Public site at **floods.alexkholland.dev**: a static export of the warehouse's `mart` views served from private S3 through CloudFront to a React SPA. Plan: "Phase 3 Plan: Website" (claude.ai project doc). Account: [AWS Account](aws-account.md). Content rules: [Methodology](methodology.md). Data: [Website Marts](website-marts.md). Back to [tasks](tasks.md).

The repo design doc is `docs/website.md`. Terraform goes in `infra/aws/` (runbook in `infra/aws/README.md`), the export in `src/dw_etl/export/`, the app in `web/` (runbook `web/README.md`).

## Milestones
| | Scope | Status |
|---|---|---|
| **M0** | Scaffolding and guardrails | **done**: [PR #3](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/3) merged as `9b8ba61` (2026-11-30) |
| **M1** | Terraform infra: state bucket, private S3, CloudFront + OAC, ACM (us-east-1), custom domain, exporter user, read-only role | **done**: [PR #4](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/4) merged as `1d099ed` (2026-12-01). `enable_custom_domain` default flipped to `true` in [PR #5](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/5) (`8b3bada`; plan "No changes"). |
| **M2** | Export step: `mart` → static JSON → S3 (`data/`) | **merged**: [PR #6](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/6) as `bbaac97` (2026-12-01); not yet deployed to CT 220. `data/` holds run `20261201T124017Z-local`. Nightly is wired but off (`DW_EXPORT_ENABLED`). |
| **M3** | React skeleton + headline (upper/lower bound by period) + methodology page | **merged**: [PR #7](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/7) (retargeted to `main`) as `1ac0736` (2026-12-01). Not deployed; the site still shows the placeholder. |
| **M4** | Map, state/county drill-down, undeclared-events list | **live** 2026-12-02: [PR #11](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/11) merged `fb94f52`, export run `20261202T162248Z-e45` (adds county_period/*, declaration_lag.json; schema_version 1), site deployed. |
| **M5** | Polish + make the repo public | **in review** 2026-12-02: [PR #13](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/13) (data-as-of fix + hc-ping lines), [PR #14](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/14) (meta, Lighthouse, README, decisions, CI, license). Repo still private; not deployed. |

## Owner to-do (in order)
1. ~~**Review and merge [PR #6](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/6)** (M2 export), then retarget [PR #7](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/7) to `main` and review and merge it.~~ Done 2026-12-01 (`bbaac97`, `1ac0736`).
2. **Deploy the site:** `web/scripts/deploy.sh --dry-run`, then `web/scripts/deploy.sh` (profile `alex`). It replaces the placeholder and reads the `data/` run that is already live. Check https://floods.alexkholland.dev/ and the browser console.
3. ~~Create the exporter key~~ Done 2026-12-01 (see "Export hardening + CT 220 enablement" below).
4. ~~Let CT 220 read `mart` as `analyst_ro`~~ Done 2026-12-01.
5. ~~Deploy `main` to CT 220~~ Done 2026-12-01 (`af1bf50`).
6. ~~Test and enable the export~~ Done 2026-12-01: run `20261202T012427Z-e39` live, `DW_EXPORT_ENABLED=true`.
7. **When the nightly export fails with exit 3** (headline outside tolerance, see below): review `params.headline_diff` of the failed `export` row in `meta.etl_runs`, then `ssh root@192.168.1.22 'dw-etl export --accept-headline-change'`. Replaces the old "update expected.json after each reload".
8. **Rotate the exporter key by 2027-03-02** (90 days; see [AWS Account](aws-account.md)).

## Decisions while unattended (2026-12-01)
Long unattended session (owner away). Each judgment call is recorded here.

**Housekeeping**
1. **PR #4** merged as a merge commit (`1d099ed`); branch deleted locally and on origin.
2. **`enable_custom_domain` default → `true`** (PR #5). A plain `terraform plan` (profile `alex`, no `-var`, no tfvars) said **"No changes"**, so it was merged (`8b3bada`). The README now says rollback = `-var enable_custom_domain=false`.

**M2 export** ([PR #6](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/6), not merged)
3. **No V009.** `analyst_ro` can't read `meta` at all, so the schema was read from `pg_catalog`. `source` is free text, and the status check already allows running/success/failed/skipped, so `source='export'` needs no migration.
4. **Two connections.** The reader is `DW_EXPORT_DSN` (default `user=analyst_ro`, the rest from PG*). Logging goes to `meta.etl_runs` on the PG* connection (etl_writer on CT 220) and degrades to a warning when it can't write. On CT 220 this needs a `pg_hba` line for `analyst_ro` from 192.168.1.22 and an `analyst_ro` entry in `~etl/.pgpass`. Today pg_hba allows `analyst_ro` only from .206/.221.
5. **run_id** = `YYYYMMDDTHHMMSSZ-e<export's own etl_runs id>`, or `-local` when the run couldn't be logged. Today's run is `20261201T124017Z-local`.
6. **The transform's change check now ignores `export` rows** (`source NOT IN ('transform','export')`). The export also keeps `rows_loaded` NULL and avoids the `pruned` key, so it can never make the transform think staging changed.
7. *(Superseded 2026-12-01 by the tolerance check, PR #8.)* **Shares are the MV's published 1-dp values** (23.9 / 20.7 / 7.8 / 6.8). The known 2-dp figures are recomputed from the file's counts and dollars and checked against **pinned `expected.json`**. A FEMA reload that moves the headline therefore **aborts the export until a human reviews and updates expected.json** (or sets `DW_EXPORT_EXPECTED`). This is deliberate, but the nightly will fail after the next claims reload until you do it.
8. **Nightly gating by data, not by exit code.** `export --nightly` is a no-op unless `DW_EXPORT_ENABLED=true`. It is `skipped` when the live manifest's `last_successful_transform` equals `v_data_freshness`'s. That equals "after a transform that actually ran", and a failed export catches up the next night. The exporter has no `GetObject`, so it reads the live manifest through CloudFront (`DW_EXPORT_PUBLIC_MANIFEST_URL`, ≤ 60 s stale).
9. **The manifest lists all 1,757 files with sha256** (per spec): 226 KB raw, **84 KB gzipped**, fetched first on every visit. Kept as specified. **Recommendation:** move the per-file list to `data/<run_id>/files.json` in schema v2 and keep the manifest to run_id + data_as_of.
10. **Each run carries a copy of its own manifest** (`data/<run_id>/manifest.json`, not listed), so rollback is one `aws s3 cp`. The first run predates this (it's the only run).
11. **Layout details.** `county_year/<year>.json` has `is_reliable_period` at the top level (constant per year, asserted). Events drop `county_name`/`state_code`/`loss_year`, which come from counties.json or the date. `disasters/index.json` has no has-file flag: a file exists iff claims > 0 (reconciled).
12. **Reconciliation details.** Dollar sums may differ by ≤ $0.50 per row (whole-dollar rounding). It also checks that state rows sum to ALL/ALL, that published 1-dp shares match the recomputed ones, that every fips is in counties.json, and that the index claims match the disaster files.
13. **Safety.** The S3 destination refuses any prefix outside `data/`. Prune only touches names matching the run_id pattern.
14. **Local tooling.** `aws login` sessions need `botocore[crt]` in the venv (installed locally only; CT 220 will use static keys). `.gitignore` `data/` → `/data/`, so `web/src/data/` is tracked.

**M3 web** ([PR #7](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/7), stacked on #6, not merged)
15. **TypeScript 6.0, not 7.** typescript-eslint 8.74 supports TS < 6.1. Otherwise the latest stable releases: Vite 8, React 19, React Router 8, Vitest 5, ESLint 10, Plot 0.6.19.
16. **CSP: no relaxation and no Terraform change.** Plot appends a `<style>` element to every SVG, which is a `style-src-elem` violation under `'self'` (a control build showed 2 violations). The app removes it before the SVG is attached and ships the same rules in `styles.css`. Plot's other styles go through CSSOM, which CSP doesn't restrict. `npm run csp-check` (headless Chrome over CDP against `vite preview` with the prod headers) found no errors or violations on 6 routes, including chart hover. So no `terraform plan` was needed.
17. **Chart form:** one range per period (hollow dot = lower bound, filled = upper), claims and dollars on one % axis. Colors are categorical slots 1–2, validated in light and dark. Light-mode orange is 2.88:1, so the chart has direct labels plus a visible data table. Plot is lazy-loaded (93 KB gzipped chunk).
18. **Lead sentence** uses the claims placeable in a county (2,299,315) as the base, since no-county claims are excluded from the shares; total paid is $87.7 billion (nominal).
19. **State table:** every column sortable (default lower-bound share of claims, descending), plus a period selector so greyed small cells are meaningful. Nulls show as "—" (nothing to divide by).
20. **Methodology page:** drafted from [Methodology](methodology.md). Fixed figures are quoted as text. The ±7-day sensitivity is phrased as "about one percentage point, to about 22.8% / 7.4%" because the note's "23.8%" predates V007 and would clash with the 23.9% headline. Dataset names are "Disaster Declarations Summaries (v2)" and "NFIP Claims (v3)".
21. **GitHub link:** text placeholder ("link to follow") until the repo is public; `GITHUB_URL` in `web/src/lib/site.ts`.
22. **deploy.sh** (written, not run) keeps old hashed assets (no `--delete`) and gives non-hashed files (favicon) `max-age=3600`. It saves the live `index.html` to `web/.deploy-history/` for rollback. It uses profile `alex` because the exporter can't write `site/`.
23. **Focus management:** focus moves to `<main>` on client-side navigation only, not on first load, so the page doesn't show a focus outline.

## Decisions while unattended (2026-12-02)
Unattended session (owner away). Authorized: read-only checks, branches, local builds and tests, PRs. Nothing was merged or deployed, CT 210/220 weren't changed, and nothing was written to S3.

**Overnight check (2026-12-02 03:30 UTC nightly), read-only**
- etl_runs 41 (declarations, success, 1.7 s, 13 records read, 0 changed) and 42 (claims, success; dataset unchanged since 2026-11-16).
- 43 (transform, **skipped**, `since_run` 35).
- 44 (export, **skipped**, 2.8 s, reason "no new transform", current_run `20261202T012427Z-e39`). The unit exited 0.
- Live manifest run_id: `20261202T012427Z-e39`.
- `.bak` files still present (not deleted; not authorized): CT 220 `/etc/dw-etl.env.bak-20261201` (root:root 0644, 99 B, no secrets) and CT 210 `/etc/postgresql/17/main/pg_hba.conf.bak-20261201` (postgres 0640).

**Alerting ([PR #10](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/10), "ops: healthchecks.io dead-man's switch for the nightly")**
1. **The pinger is Python, not curl.** CT 220 has no curl, and installing it would change the CT (not authorized). `infra/bin/hc-ping` runs on the system `/usr/bin/python3` (3.13) with the standard library only. A broken venv or deploy is therefore still reported.
2. **`dw-etl-daily.sh` is now bash.** It needs arrays and `PIPESTATUS` to tee each step into a temp log and keep exit codes. bash is at `/usr/bin/bash` on CT 220. The output still goes to the journal.
3. **"3 retries" = 1 try + 3 retries, 2 s apart, 10 s timeout each.** There are no retries on a 4xx other than 429, because a wrong check URL won't fix itself. Pings always exit 0, and the URL is never printed (it works like a credential).
4. **Start and finish share a `?rid=` UUID**, so healthchecks.io shows the run's duration.
5. **On failure, the summary leads the POST body:** the failed steps with exit codes, then the export's `headline outside tolerance …` line when it exits 3, then the last 10 KB of output.
6. **Recommended check settings:** cron `30 3 * * *` UTC, 1 h grace. A missed night (host down, timer broken) is caught by the schedule.
   **Live 2026-12-02:** the owner created the healthchecks.io check (cron `30 3 * * *` UTC, 1 h grace). `HC_PING_URL` was appended to `/etc/dw-etl.env` on CT 220 (still root:etl 0640), sent over stdin so it never appeared in a command line or in output. The URL works like a credential, so it is never written to git or the vault. A manual `systemctl start dw-etl-daily.service` at 21:44 UTC exited 0 with no `hc-ping:` failure lines in the journal (the pinger is silent on success). The owner confirms /start and success in the dashboard. That run was not a skip-only run: FEMA had republished all 70,653 declaration rows, so the transform ran, and export run `20261202T215430Z-e49` was published within tolerance.

**M4 ([PR #11](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/11))**

7. **No contract change at first** (superseded by item 26: the period view added backward-compatible export files and needed a re-export).
8. **Map metrics are counts, not shares.** "Claims outside, lower bound / upper bound" = the count of `outside_undeclared` / both outside statuses. "Dollars outside" = **lower bound** $ (`paid_outside_undeclared`). Total claims = `claims`. Shares (lower–upper) are in the tooltip and the tables. Reason: the instruction to take the fixed scale from `county_year/index.json` only makes sense for counts and dollars (the index has no share ranges), and county-year shares are very noisy.
9. **Color scale:** log-decade bins with a top bin of 10^k+, fixed per metric from the index max over **all** years. For the upper bound the index has no max of the sum, so max(osd) + max(ou) is used; that only affects the top bin's label. Palette: the site's one-hue blue ramp (dataviz skill sequential ramp), light → dark, flipped in dark mode. "Fewer than 10 claims" and "no claims" are neutral greys. Designation gaps are drawn as two-tone hatching so they show on every fill.
10. **The slider runs 1978 to the latest year, and the default year is the latest *complete* year (2025).** 2026 is still receiving claims and shows ~100% outside, because new claims aren't matched yet. That year is labelled "(to date)".
11. **Territories:** us-atlas does contain PR/VI/GU/AS/MP, but `geoAlbersUsa` doesn't project them. The map page lists every county-year with claims that isn't drawn (territories, plus codes without a 2017 boundary, e.g. FSM/RMI areas) in a table under the map.
12. **County names are cleaned for display:** "Ocean (County)" → "Ocean County"; notes like "(in PMSA …)" and "(County-equivalent)" are dropped. The data is untouched.
13. **Keyboard map:** the canvas is focusable. Arrow keys move to the nearest county in that direction (within ±60°), Enter selects (outline, details panel, `?county=`), and Escape closes the tooltip. A live region announces the focused county. Tables carry the same data.
14. **Disasters list = declarations with ≥ 1 matched claim** (1,687 of 2,740 flood-relevant), as specified. The detail page also works for 0-claim declarations (the nearest-declaration links on the events page can point to one) and says "no matched claims".
15. **The gap's before/after** is derived from the nearest declaration's `incident_begin_date` in `disasters/index.json`; `gap_days` itself is unsigned.
16. **The undeclared list also has a state filter** (not requested; cheap and useful). The toggles live in the URL (`declared=1`, `early=1`).
17. **Methodology:** it had no "coming soon" wording to remove. §9 now links the three pages and states the map rules.
18. **Lazy loading uses `React.lazy` + Suspense rather than the router's `lazy`.** With the router's `lazy`, a direct visit logged a "No HydrateFallback" warning and dropped the header while loading.
19. **Accessibility fixes found by axe:**
    - Plot's per-mark `<g aria-label>` (Home, an existing issue): the inner labels were removed and the svg is `role="img"`.
    - The greyed small-cell rows were 3.4:1 and now meet AA: #6e6e6e (5.1:1) light, #949494 (5.6:1) dark.
20. **Dev dependencies** for the a11y check: `playwright-core` 1.65.1 + `@axe-core/playwright` 4.14.0 + `axe-core` 4.14.0. They're pinned to releases ≥ 2 weeks old (1.65.2 was published yesterday) and use the system Chrome, with no browser download.
21. **Mobile tables:** the 8-column events table scrolls horizontally inside its focusable region, the same pattern as M3. The page itself doesn't overflow (checked by the a11y script).

**Follow-up (2026-12-02, owner present)**

22. **[PR #10](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/10) merged** as `461a969` (alerting); not yet deployed to CT 220.
23. **2026 reads high, but there is no rule or data defect** (read-only as `analyst_ro`).
    - Nationally 2026 is 57.3–62.1% outside: 11,166 claims, of which 4,230 matched, 533 were declared elsewhere in the state and 6,403 were undeclared. The "≈100%" is county-level: counties hit only by undeclared local floods, e.g. the NJ shore on 2026-09-26 (nearest county declaration: Ida 2021).
    - Causes: no large declared flood so far (2025 46.0–48.1% of 13,152; 2017 8.5%; 2024 8.9%), declaration lag (flood DR median 62 days, p90 115; half the outside claims are from the last 3 months) and claims lag.
    - 52 flood-relevant 2026 declarations, 50 with county rows; the 6 without an end date don't matter yet.
    - The 2020-26 headline is 20.71 / 22.99% (2020–25: 19.23 / 21.41%; 2020–24: 17.89 / 20.08%).
    - FEMA stamps amended designation rows with the original declaration date, so designation lag can't be measured from `fct_disaster_area`.
24. **The map shares are now the default** (`metric=lower|upper`) on fixed bins 0 / <10 / 10–25 / 25–50 / 50–75 / 75–100%. Under 10 claims is grey with no share; the Top 20 for a share only ranks county-years with ≥ 25 claims. `claims` = total claims and `dollars` = $ outside, lower bound, both with index scales.
    - The previous "claims outside" counts are no longer selectable, because the four deep-link values were fixed. They remain in the tooltip and tables.
25. **The open-year note** takes its figures from the data (year totals, the previous year, the FEMA claims date). The constants "62-day median lag" and "under 10% in 2017 and 2024" are documented in the code.

26. **The map defaults to multi-year.** New export files `county_period/<period>.json` (all_1986_plus, 1986-89, 1990s, 2000s, 2010s, 2020-26), reconciled against SQL sums. View switch: Period (default "1986–2026, all years (2026 to date)") / Single year. `?year=` without `view=` still opens the year view. Without period files the map falls back to years only, so deploying the site before the export re-run is safe.
27. **The declaration lag is computed in the export** (`declaration_lag.json`: flood-relevant DRs with incidents in the 5 complete years before the latest; median 62 / p90 115 days for 2021–25). It feeds the Home "How to read this" line, Methodology §10 "The latest years are provisional", and the map notes. "Roughly the last N months" = p90 in months.
28. The `run_manifest` path pattern now allows a `-<digits>` suffix (`county_period/1986-89.json`).

## M5: polish and publish (2026-12-02, owner away)
Authorized: code/docs, local builds/tests, read-only checks on CT 210/220, deleting the two named `.bak` files, `gh` repo metadata. Not authorized: making the repo public, history rewrites, deploying the site, CT 220 config, branch protection.

**Fix PR ([#13](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/13), "fix: data-as-of date")**
29. **No timestamp in the chain was wrong.** `meta.etl_runs` transform 48 finished 2026-12-02 21:54:29.622959 UTC → `v_data_freshness` → manifest `data_as_of.last_successful_transform` `2026-12-02T21:54:29.622959Z` → the live footer showed "December 2, 2026" (headless Chrome, UTC / Chicago / Los Angeles). "November 30" was correct for run e45 (a `--force` re-export of transform 35, 2026-11-30 15:56 UTC). It only persists in a **tab opened before 21:54**, because the client read the manifest once per page load and the footer never re-read it.
30. **Fix:** the client re-reads a manifest older than 5 min (a failed re-read keeps the last good one; a new run drops the old run's cached files); the footer re-checks on every navigation and on tab focus. Tests for both. **No export re-run needed**; the fix ships with the next site deploy.
31. **hc-ping** logs `hc-ping: start sent` / `success sent` / `fail sent` per ping that gets through, never the URL (tests assert both). Effective on CT 220 after the app is redeployed there (not done: CT 220 change).

**M5 PR ([#14](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/14))**
32. **Lighthouse** (13.7, local build with production headers) performance before → after, mobile / desktop: `/` 86→97 / 76→100, `/map` 59→59 / 74→92, `/disasters` 86→88 / 76→100, `/disasters/4332` 63→77 / 75→99, `/undeclared-floods` 61→75 / 68→92, `/methodology` 100 / 100. A11y and best practices 100; SEO 91 → 100 (robots.txt). The cheap fix was CLS (up to 0.98): the footer was pushed below the fold when data replaced "Loading…" → `main { min-height: 100vh }`; the declaration map reserves its space. Not fixed: mobile LCP/TBT on `/map` (geometry) and `/undeclared-floods` (`events.json`).
33. **Meta:** `usePageMeta` per route (title, description, canonical = path only, og/twitter, `noindex` on unknown routes and declaration numbers); static OG/Twitter tags in `index.html`; `og-image.png` 1200×630 composed in headless Chrome from the live map canvas + the headline range (20.7–23.9% of 2.3M claims; 6.8–7.8% of $87.5B). `robots.txt`, `sitemap.xml` (5 pages; declaration pages not listed, the list changes with the data).
34. **Running without the homelab:** `infra/local/bootstrap.sql` (roles, schemas, `meta.etl_runs`, as the integration tests) was checked on a throwaway `postgres:17` container: V001–V008 apply, a one-page load + transform work. **A one-page claims sample is all 1978 losses**, so the export fails its schema check on the empty headline (`paid_total` NULL); the README says to use the full load for the export, and offers `npm run data:live` (downloads the live export, sha256-checked) for the site alone. Not changed in the exporter (production never has an empty headline).
35. **CI** (`.github/workflows/ci.yml`): ruff + pytest (DB tests skip), web lint/typecheck/test/build, gitleaks full history (release binary, sha256-pinned; not the gitleaks action, which needs a licence for orgs). Actions pinned by SHA: checkout v7.0.1, setup-python v7.1.0, setup-node v7.2.0. Python 3.13 (as CT 220), Node 22 (`engines`).
36. **LICENSE: MIT** for the code (© Alex K. Holland); README states OpenFEMA data is public domain and carries FEMA's not-endorsed / cannot-vouch statement. Flagged for the owner's confirmation.
37. **`REPO_PUBLIC`** in `web/src/lib/site.ts` (false) gates the footer GitHub link and the Methodology "About" section (§11). Checked with the flag on in a local build: renders, 0 axe violations, no overflow at 375/1280 px.
38. **Pre-public audit** (report only): gitleaks full history (39 commits) and trufflehog 3.100.1 (checksum-verified, temp dir, `--no-verification`): 0 findings. History grep: no account ID, hc-ping URL, AWS keys, private keys or pgpass lines; `192.168.` in CLAUDE.md, docs/architecture.md, .env.example, V001 (fine under the new policy); `password=test` in a test DSN for a throwaway container (fine); the owner's personal email is the **author of the 12 GitHub-web merge commits** (privacy; fine under the policy unless the owner objects).
39. **Housekeeping:** deleted exactly `/etc/dw-etl.env.bak-20261201` (CT 220, root:root 0644, 99 B, keys `PGHOST PGDATABASE PGUSER PGSSLMODE DW_RAW_DIR`) and `/etc/postgresql/17/main/pg_hba.conf.bak-20261201` (CT 210, postgres 0640, 6,215 B).
40. **Curated vault export** in `docs/dev-brain/` (PR #14): kebab-case copies of 8 notes, wikilinks → relative links, account ID → `<account_id>`; removed: the sign-in method (Builder ID / email alias), the SMS alert detail, the unattended sessions' "at work" wording → "away".
41. **Repo metadata** set with `gh repo edit` (2026-12-02): description, homepage https://floods.alexkholland.dev, topics data-engineering, etl, postgresql, terraform, aws, cloudfront, react, fema, nfip. Visibility still PRIVATE.
42. **CI is green on PR #14** (run 47022064550): python (ruff; pytest 109 passed / 35 skipped), web (63 tests, build), gitleaks (42 commits, no leaks). The first two pushes failed in 0 s on a YAML error in the gitleaks step (quoted scalar followed by text), fixed with a block scalar. PR #13 has no CI run: the workflow only exists on the M5 branch until it merges.

## Export hardening + CT 220 enablement (2026-12-01, owner present)
**[PR #8](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/8)** merged as `af1bf50`:
- **Headline tolerance** replaces pinned `expected.json`. The comparison is against the `headline.json` of the run the live manifest points to; shares are recomputed to 2 dp. All thresholds are in the `Tolerance` block in `src/dw_etl/export/tolerance.py`:

  | national row | each share | claims |
  |---|---|---|
  | ALL/ALL | ±0.5 pt | drop ≤ 1% |
  | 1986-89 … 2010s (closed) | ±0.5 pt | – |
  | 2020-26 (open) | ±2.0 pt | – |

  - **Outside tolerance:** no files are written, the exit code is 3, and `meta.etl_runs` records `failed` with the diff (`params.headline_diff`). Re-run with `--accept-headline-change` after review.
  - An empty destination passes with a warning. An unreadable published headline, or an unreadable manifest, fails closed.
  - State rows aren't compared.
- **Slim public manifest:** `{schema_version, run_id, generated_at, data_as_of}`, 543 B (was 226 KB). The full file list is in `data/<run_id>/manifest.json`. Rollback source: `data/<run_id>/public-manifest.json`. `schema_version` stays 1. This resolves decision 9 / the manifest-size question.
- **Tests:** pytest 95 passed, plus the integration test against `dw`; vitest 23 passed.

**CT 220 enablement**
- **pg_hba (CT 210):** added `hostssl dw analyst_ro 192.168.1.22/32 scram-sha-256` as line 137. It matches the existing `analyst_ro` lines, which are `hostssl`, and `ssl` is `on`. `pg_hba_file_rules` showed 0 errors, then reload. Backup: `/etc/postgresql/17/main/pg_hba.conf.bak-20261201`.
- **`~etl/.pgpass`:** the `analyst_ro` line was copied from the workstation's `.pgpass` over ssh without being displayed (etl:etl 0600). Tested from CT 220 as etl: connects as `analyst_ro` over SSL and reads `mart`.
- **Deploy:** `main` `af1bf50` via `git archive`, then `pip install -e` (jsonschema 4.26.0, boto3 1.44.17). All 115 tracked files are hash-identical. The `dw-etl` wrapper is unchanged.
- **Exporter key:** created **2026-12-02 01:24 UTC** (evening of 2026-12-01 local) with profile `alex`, the only key on `svc/dw-etl-exporter`.
  - The output of `create-access-key` was piped over ssh into a script on CT 220 that rewrote `/etc/dw-etl.env` atomically. The secret was never displayed and never written to a local file or history.
  - The file is now **root:etl 0640**. Besides the key it holds `DW_EXPORT_ENABLED`, `DW_EXPORT_DEST`, `DW_EXPORT_PUBLIC_MANIFEST_URL`, `DW_EXPORT_DSN=user=analyst_ro` and `AWS_REGION=us-east-2`.
  - Pre-change copy: `/etc/dw-etl.env.bak-20261201` (no secrets).
- **Finding: `/etc/dw-etl.env` was root:root 0644** (world-readable) before. Checked: it held only `PGHOST`, `PGDATABASE`, `PGUSER`, `PGSSLMODE`, `DW_RAW_DIR`, with no password or other secret (passwords are in `~etl/.pgpass`). So nothing was exposed, and the 0640 rewrite closes it before the key went in.
- **Exports on CT 220:**
  - `--dry-run --force`: all checks passed, including the headline comparison against the published `20261201T124017Z-local`.
  - `--force`: run **`20261202T012427Z-e39`** (etl_runs 39, success, 20 s; 1,757 files, 5.47 MB / 1.43 MB gzipped).
  - Verified via `https://floods.alexkholland.dev/data/manifest.json`: 200, `max-age=60`, slim, new `run_id`. The run's `manifest.json` and `public-manifest.json` are immutable, and `public-manifest.json` = the live manifest.
- **`DW_EXPORT_ENABLED=true`:** `export --nightly` logged run 40 `skipped` (no new transform). That skip still saw the old run ID through CloudFront (≤ 60 s staleness, as designed). The nightly timer runs next at 2026-12-02 03:30 UTC.
- **Not done (by design):** the web app is not deployed. The owner reviews locally first, then runs `deploy.sh`.

## M2 log (2026-12-01)
- Dry run, then a local export (scratchpad), then **one upload** to `s3://floods-site-<account_id>/data/` (profile `alex`, as `analyst_ro`): run `20261201T124017Z-local`, **1,757 files**, 5.47 MB raw / **1.41 MB gzipped**, 20 s. Largest file: `events.json` 1,236 KB (**191 KB gzipped**). All files are under the 500 KB gzipped target. `manifest.json` is 226 KB / 84 KB gzipped.
- **Verified via https://floods.alexkholland.dev:** manifest **200**, `application/json`, `public, max-age=60`. `headline.json` **200**, `public, max-age=31536000, immutable`, brotli, sha256 = manifest. Missing run file and `/data/missing.json`: **404**.
- Tests: pytest 76 passed (35 skipped: existing DSN suites). The integration test against `dw` (DSN-gated) passes. ruff clean.

## M3 log (2026-12-01)
- `npm test` 21 passed; `tsc -b`, `eslint .` clean; `npm run build` OK. Main chunk 346 KB (109 KB gzipped), chart chunk 277 KB (93 KB gzipped), CSS 5 KB.
- CSP check clean on `/`, `/methodology`, `/map`, `/disasters`, `/undeclared-floods`, and a 404 route (see decision 16).
- Screenshots reviewed (desktop light, mobile dark): layout OK. Tables scroll horizontally on mobile inside focusable regions.

## M1 log
**2026-11-30:**
- **Bootstrap apply** (7 resources): state bucket `floods-tfstate-<account_id>`. Its own state was migrated into it (`bootstrap/terraform.tfstate`).
- **Main apply 1** (`enable_custom_domain = false`): 18 resources. **No SCP denials.**
- **Profile `alex-ro`** works (claude-readonly, chained from `alex`; reading state objects is denied). CLAUDE.md makes it the default for reads.
- **Commit:** `ed2e6b9`, pushed.
- **Stopped at the DNS step:** the Cloudflare records weren't there yet, so apply 2 wasn't run.

**2026-12-01:**
- **DNS:** the owner added both Cloudflare records (DNS only). `floods` resolves to CloudFront addresses, not a Cloudflare proxy. The `aws login` session had expired, and the owner renewed it.
- **ACM:** **ISSUED** at 12:17 UTC; valid until 2027-06-17.
- **Plan 2, first run:** 1 to add, **2** to change. This **did not match the pre-approval**, so it was not applied.
  - The extra change was the site bucket policy. Its `aws_iam_policy_document` data source reads the distribution ARN, so it's deferred to apply time whenever the distribution has pending changes, which showed the policy as "known after apply".
  - **Code-only fix:** the policy is now built with `jsonencode` from the same values.
- **Plan 2, re-run:** exactly 1 to add (certificate validation), 1 to change (distribution: alias `floods.alexkholland.dev`, `sni-only`, `TLSv1.2_2021`), 0 to destroy. The policy no longer appeared, so the live policy already matched.
  - That matched the pre-approval, so it was applied: **1 added, 1 changed, 0 destroyed**. The distribution redeployed in about 3 minutes.
  - A plan afterwards with `-var enable_custom_domain=true` shows **no changes**.
- **Placeholder:** `site/index.html` uploaded ("Coming soon", `text/html; charset=utf-8`, `Cache-Control: max-age=60`, no inline styles because of the CSP).
- **Commit:** `6f506e3` (gitleaks passed). PR #4 opened; merged 2026-12-01 (see above).
- **Cleanup:** no local state, plan files or `.terraform/` folders are left.

**Outputs**

| | |
|---|---|
| site bucket | `floods-site-<account_id>` (prefixes `site/`, `data/`) |
| distribution | `E15MRMMJEQ7VSS`, `d1xcjsgmdw5wun.cloudfront.net`, alias **floods.alexkholland.dev** |
| certificate | `arn:aws:acm:us-east-1:<account_id>:certificate/02714da6-fd0b-4318-b605-00475d31ebfe`, **ISSUED** |
| exporter | `arn:aws:iam::<account_id>:user/svc/dw-etl-exporter` (no keys, no console) |
| read-only role | `arn:aws:iam::<account_id>:role/claude-readonly` |

**Cloudflare records** (DNS only, keep both; the validation CNAME also lets ACM renew the certificate automatically):

| Type | Name | Target |
|---|---|---|
| CNAME | `_40cac2da028e034a2816ab4b7a7c791c.floods` | `_7b0c8635da3b548aa4fa5d9235ca81a2.wzccmgtwzk.acm-validations.aws.` |
| CNAME | `floods` | `d1xcjsgmdw5wun.cloudfront.net` |

**Verification (2026-12-01): all checks pass**

| check | result |
|---|---|
| `https://floods.alexkholland.dev/` | **200**, `text/html`, `max-age=60`, HSTS `max-age=31536000; includeSubDomains`, nosniff, X-Frame-Options DENY, strict-origin-when-cross-origin, the CSP ✅ |
| `https://d1xcjsgmdw5wun.cloudfront.net/` | 200 with the same headers ✅ |
| `/some/route` (both hosts) | 200, serves `index.html` ✅ |
| `/data/missing.json` (both hosts) | **404** ✅ |
| `/missing.js` (asset path) | 404, not rewritten ✅ |
| `http://…` | 301 → https ✅ |
| direct S3 object URL | **403** ✅ |
| TLS on the custom domain | ACM cert (Amazon RSA 2048 S18); TLS 1.2 accepted, TLS 1.1 refused ✅ |
| exporter: Put/Delete `data/x`, List `data/` | allowed ✅ |
| exporter: Put `site/index.html`, any GetObject, List `site/`, CloudFront actions | denied ✅ |
| `alex-ro`: list the state bucket / GetObject on state | allowed / explicit deny ✅ |
| `terraform fmt -check` / `validate` / checkov | clean / valid / 0 failed (98 passed, 18 justified skips) ✅ |

**Simulator gotcha:** `iam simulate-principal-policy` needs `--context-entries ContextKeyName=aws:RequestedRegion,ContextKeyValues=us-east-2,ContextKeyType=string`. Without it, the Region SCP makes every regional action look like an `explicitDeny`. That's a simulator artifact, not a denial.

**Re-init after a fresh clone:**

```bash
B=floods-tfstate-$(aws sts get-caller-identity --profile alex-ro --query Account --output text)
terraform -chdir=infra/aws/main init -backend-config="bucket=$B"
```

`enable_custom_domain` now defaults to `true` (PR #5); a plain `terraform plan` shows no changes.

## M0 log (2026-11-30)
- **Account:** `<account_id>`, profile `alex` (`aws login`), Region us-east-2. The $20 spend limit (alerts at 50/75/90%) was verified in AWS Settings.
- **Tools:** Terraform 1.17.2 + aws 6.74.0 work with `aws login` directly. gitleaks 8.30.1 hook in place. Both tools installed checksum-verified in `~/.local/bin`.
- **Layout:** `infra/` already held the homelab config, so the website's Terraform went in `infra/aws/`. PR #3 merged (`9b8ba61`).

## Open questions
- ~~Where the export runs~~ → nightly on CT 220 (after the transform, gated by `DW_EXPORT_ENABLED`); the key is created out of band and kept in `/etc/dw-etl.env` (owner to-do 3).
- **Data access:** static export only, or an API over `mart` for drill-down. M2 assumes static; the per-year and per-declaration files cover M4's drill-down.
- **Deploys under the SCP:** no OIDC provider means no GitHub Actions deploy role, so deploys are manual (`web/scripts/deploy.sh`, profile `alex`).
- ~~**Manifest size** (decision 9)~~ → slim public manifest, file list in the run (PR #8, schema_version 1).
- ~~`enable_custom_domain`~~ → flipped (PR #5).
