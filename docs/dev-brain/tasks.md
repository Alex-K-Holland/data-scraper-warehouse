---
title: "Task backlog (tasks.md)"
snapshot: 2026-12-02
source: Obsidian vault, dev-brain/02-Projects/data-scraper-warehouse/tasks.md
---

# Active Tasks

- [x] Set up project repository & virtual environment
- [x] Homelab infra setup (2026-11-18): CT 210 dw-postgres (PG 17, db `dw`, schemas/roles/pg_hba), CT 220 dw-etl (venv, `etl` user), TrueNAS backup mounts, nightly pg_dump, read-only Proxmox MCP — see [architecture](../architecture.md)
- [x] Choose warehouse backend → homelab PostgreSQL 17 (system of record)
- [x] Fix backup path (2026-11-25): `truenas-dw` NFS registered on the host and bind-mounted into both CTs; verified with `findmnt` + write tests (CT 210 `/mnt/backups`, CT 220 `/mnt/raw`). Cause: `pvesm add` failed silently on day 1 (placeholder export path); always check `pvesm status` and `findmnt`
- [x] Move pg_dump to 06:00 UTC, after the 03:30 UTC ETL (2026-11-25)
- [x] Check the 2026-11-26 06:00 UTC dump + test restore (2026-11-26): 461 MiB, restored into scratch db `dw_restore_test` in 4m41s, no errors; row counts of all `core` tables, `meta.etl_runs` and `staging.openfema_raw` match `dw` exactly; scratch db dropped. Command in [architecture](../architecture.md) → Backups
- [ ] Confirm/create weekly vzdump job for pool `dw` (none in the last 40 node tasks, 2026-11-25)
- [x] Choose the data source (USASpending.gov was only an example) + log it in `scraping-targets.md` → OpenFEMA (2026-11-25)
- [x] Design its star schema; write migrations for `staging`/`core`/`mart` as `dw_migrator` (start with `SET ROLE dw_owner;`) → V001, V002
- [x] Expand `ScrapedRecord` in `warehouse/models.py` to match the staging schema; wire up SQLAlchemy/psycopg to `dw` → superseded by `src/dw_etl/models.py`
- [x] Build extractor/loader in CT 220, archiving raw payloads to `/mnt/raw` and logging to `meta.etl_runs` (2026-11-25)
- [x] Choose ETL scheduler (systemd timer vs cron) → systemd timer, 03:30 UTC
- [x] Claims backfill finished 2026-11-25 22:23 UTC (run 10): 2,731,064 staging rows, 0 rejects; transform run 13 success, 5m47s
- [x] Claims with null `countyCode` → mapped to the statewide `dim_location` row (2026-11-25, transform run 14): 45,985 claims newly located; `69000` (MP) statewide row created. Statewide claims are not matched to disasters. Run 14's `rows_loaded` 45,986 = those 45,985 fact updates + the 1 `dim_location` insert; the other 16,441 of the 62,426 county-less claims are state `UN`
- [x] 16,441 claims with state `UN` had no location → Unknown member `00000` (`UN`, `Unknown`) via V004 (applied 2026-11-26 17:17 UTC); `fct_nfip_claim.location_key` now NOT NULL; transform 18 (forced) changed 0 rows. Verified 2026-11-26: mart national total = `sum(total_paid)` of `fct_nfip_claim` = $89,990,038,937.60 over 2,731,064 claims (`00000`: 16,441 claims, $81,876,987.08)
- [ ] Decide whether statewide (`000`) declarations should match county claims
- [x] Prune guard now compares against the previous snapshot's size (`params.snapshot_rows`, ≥95%); refusal logs a warning and keeps rows (2026-11-25)
- [x] Nightly transform skips (logs `status='skipped'`) when no ingestion run changed staging since the last successful transform; `transform --force` overrides (2026-11-26)
- [x] Apply migration V003 (allows `skipped` in `meta.etl_runs.status`) to `dw`, THEN deploy the new code to CT 220 (2026-11-26): V003 applied 17:08 UTC; `c53dd53` deployed to `/opt/etl/app`, `transform --help` shows `--force`
- [x] `dw-etl` wrapper for manual runs (2026-11-26): `7d8f743` deployed, installed as root-owned `/usr/local/bin/dw-etl`; loads `/etc/dw-etl.env`, runs as `etl` with `HOME=/home/etl`; `dw-etl-daily.sh` uses it. Verified: `ssh root@CT220 dw-etl transform` logged run 19 `skipped` (`since_run` 18)
- [ ] Check the 2026-11-27 03:30 UTC nightly run: first run of `dw-etl-daily.sh` through the wrapper; unless OpenFEMA published new data, both ingestions load 0 and the transform logs `skipped` with `params.since_run` = 18
- [ ] Check the first monthly claims reload prunes the old snapshot as designed (untested against a real reload). The first reload falls back to "rows held before the run" because run 10 predates `snapshot_rows`
- [ ] If a full load fails after inserting rows from a new snapshot (e.g. mid-run reload), the leftover rows inflate the prune baseline and the next reload may refuse to prune: clean them up by hand if `prune_refused` appears
- [x] Phase 2: match audit (2026-11-30) → [Match Audit 2026-11-30](match-audit-2026-11-30.md). Read-only as `analyst_ro`; queries in repo `analytics/diagnostics/` (commit `7483f65`, merged to `main` via PR #1). Current matching used all types: 146,509 claims / $8.49B on COVID (Biological) DRs, 110,653 of them displacing a non-Biological candidate; 2020–23 match rate 95.8% vs 72.7% water-only DR/EM
- [x] Decide: restrict matching to water-related DR/EM via core.ref_incident_type, then fix in 04_fct_nfip_claim.sql + re-run --force → decided and implemented 2026-11-30, see [Flood-Relevant Matching Fix](flood-relevant-matching-fix.md): DR/EM with a water incident type or a flood term in the title (regex extended the same day: seismic waves, ice jams, snow melt, coastal storm, typhoon, hurricane, tropical storm, levees; not "heavy rain"). V005 + 02/04 transforms + integration tests (`dcdf486`, `613936e`). Unknown incident types fail the transform until a migration classifies them
- [x] Deploy fix + transform --force + verify (2026-11-30): V005 applied as `dw_migrator`; `613936e` deployed to CT 220; transform run 32 success (5m37s, 2,781 declarations re-flagged, 154,387 claims re-matched). Verified as `analyst_ro`: 2,731,064 claims / $89,990,038,937.60 unchanged, mart reconciles; matched 1,811,510 = dry run exactly (66.3% of claims, 90.2% of $; was 67.9% / 91.2%); 0 matched to non-flood-relevant, Biological or FM; 2020 = 53.3%; every period equals the dry run
- [x] [PR #1](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/1) merged + `main` deployed (2026-11-30): merge commit `3f1d72a` (audit → fix history kept); its tree is identical to the already-running `613936e`, so it was redeployed to CT 220 without `--force`. All 39 files in `main` hash-identical on CT 220; installed `/usr/local/bin/dw-etl` = repo copy; `dw-etl --help` exit 0. Branches `analytics/match-audit` and `fix/flood-relevant-matching` deleted locally and on origin. Rollback: redeploy `7d8f743` + `transform --force`
- [x] Decide early-decade treatment for headline → **loss year 1986 cutoff** (decided 2026-11-30). Before then, flood-relevant declarations record incident begin = declaration date (0-day windows; 1978–82 match 0.3–6%); 1983–85 transition; 0% from 1986. Periods: 1986-89, 1990s, 2000s, 2010s, 2020-26. See [Flood-Relevant Matching Fix](flood-relevant-matching-fix.md) → Incident-date reliability
- [x] Headline query: payouts outside declared flood disasters by state × period (2026-11-30) → [Headline - Payouts Outside Declared Flood Disasters](headline-payouts-outside-declared-flood-disasters.md). `analytics/headline/01_…sql` + CSV. Reconciles with pre-1986 (412,760 claims, $2,249,165,223.59) to 2,731,064 / $89,990,038,937.60
- [x] Near-miss robustness check (2026-11-30): `analytics/headline/02_near_miss_sensitivity.sql`. 79% of outside claims are > 90 days from any flood window in their county; padding windows ±7 days moves the headline 23.8 → 22.8% of claims, 7.8 → 7.4% of $ (footnote only)
- [x] Decide: designation gaps — footnote vs sensitivity → **split "outside" in the fact table** (decided 2026-11-30): `fct_nfip_claim.match_status` + `state_disaster_key` (V006); website shows upper and lower bounds. Queries `03_designation_gaps.sql`, `04_designation_coverage_gaps.sql`
- [x] Website marts (V006) deployed + verified (2026-11-30, run 33) → [Website Marts](website-marts.md)
- [x] Evacuation false-match check (2026-11-30): `05_evacuation_declarations.sql`. 41 Katrina host-state evacuation EMs matched 1,396 claims; the 43 pre-landfall hurricane EMs without an in-state DR are kept (decision)
- [x] V007: evacuation exclusion (`\mevacuat` → `excluded_title`) + `mart.v_designation_gaps` + `in_designation_gap` flags (2026-11-30): transform run 34 success (41 declarations re-flagged, 1,396 claims re-matched). `tests/test_marts_prod.py` 8/8: national upper / lower 23.86 / 20.72% of claims, 7.78 / 6.81% of $ (= dry run); 0 claims on evacuation declarations; Orleans 1988/1990/1991 events in gap. → [Website Marts](website-marts.md), [Methodology](methodology.md)
- [x] V008: gap flags read `v_designation_gaps` once per MV (`WITH g AS MATERIALIZED` + LEFT JOIN) (2026-11-30): applied in 9 s; transform run 35 success in 5m53s (run 34: 16m37s); refreshes 6.2 / 3.6 / 3.8 / 1.9 s (were 401 / 67 s for the two gap MVs); MV contents byte-identical (md5 over full contents), prod checks 8/8
- [x] Methodology note (every rule and judgment call) → [Methodology](methodology.md)
- [x] [PR #2](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/2) "Phase 2 analytics: headline, website marts, match refinements" merged + `main` deployed (2026-11-30): merge commit `c7cc1ed` (parents `3f1d72a` + `ea4ba60`); tree = running `ea4ba60`, so redeployed without `--force`: all 50 files hash-identical, wrapper unchanged, `dw-etl --help` OK. Branch `analytics/headline` deleted locally and on origin
- [ ] Check the 2026-12-01 03:30 UTC nightly run: first scheduled transform with the mart refresh (if staging changed; otherwise it logs `skipped` and does not refresh). If it runs: expect ~6 min and every MV refresh < 15 s in `params.mart_refresh_s`
- [x] M4 polish, [PR #12](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/12) merged `e10841e`, deployed 2026-12-02 (rollback copy `web/.deploy-history/20261202T171945Z-e10841e/`; web only, no re-export): undeclared-floods gap/pre-1986 tags, 'Days to nearest declaration', Top-20 ≥ 100 claims for periods, 'Not on the map' retitle, site-wide range rule, nowrap declaration codes.
- [x] Alerting for failed ETL runs → healthchecks.io dead-man's switch, [PR #10](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/10) merged `461a969` (2026-12-02), deployed to CT 220. Check created (cron `30 3 * * *` UTC, 1 h grace) and `HC_PING_URL` added to `/etc/dw-etl.env` (root:etl 0640; the URL is not recorded here) on 2026-12-02. A manual run at 21:44 UTC exited 0 with no ping errors and published export `20261202T215430Z-e49`. Owner to confirm both pings in the dashboard
- [x] Add CI → `.github/workflows/ci.yml` in [PR #14](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/14) (2026-12-02): ruff + pytest (DB tests skip), web lint/typecheck/test/build, gitleaks full history; SHA-pinned actions, no cloud credentials. mypy not added (no mypy config/baseline yet)
- [ ] Optional: pg_hba entry for Tailscale subnet router's LAN IP
- [ ] Optional: Proxmox firewall (add datacenter allow rule for 8006/22 from workstation first)

## Phase 3 — Website ([Phase 3 - Website](phase-3-website.md), account: [AWS Account](aws-account.md))
- [x] M0 scaffolding + guardrails → [PR #3](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/3) merged (`9b8ba61`, 2026-11-30)
- [x] Install gitleaks 8.30.1 + Terraform 1.17.2 in `~/.local/bin` (verified), spend limit verified in AWS Settings (2026-11-30)
- [x] Decide: Terraform state → **S3 backend** in the project account: `floods-tfstate-<id>` (bootstrap, versioned, S3 lockfile; partial backend config keeps the account ID out of the repo)
- [x] M1 bootstrap apply (2026-11-30): state bucket (7 resources); bootstrap state migrated into it
- [x] M1 main apply 1 (2026-11-30, `enable_custom_domain=false`): 18 resources. No SCP denials
- [x] `alex-ro` profile (claude-readonly, chained from `alex`) works; `CLAUDE.md` makes it the default for reads (2026-11-30)
- [x] Cloudflare records (DNS only): ACM validation CNAME + `floods` → `d1xcjsgmdw5wun.cloudfront.net` (owner, 2026-12-01); ACM ISSUED 12:17 UTC
- [x] M1 apply 2 (2026-12-01): first plan showed an extra bucket-policy "update" (deferred `aws_iam_policy_document` data source) → not applied; policy moved to `jsonencode` (code-only), re-plan exactly 1 add / 1 change / 0 destroy → applied. Alias floods.alexkholland.dev, `sni-only`, `TLSv1.2_2021`
- [x] M1 verification (2026-12-01): placeholder `site/index.html` uploaded (`max-age=60`); 200 + all security headers on floods.alexkholland.dev and the cloudfront.net name; `/some/route` → index.html; `/data/missing.json` 404; direct S3 403; TLS 1.1 refused; exporter + read-only permissions as designed; post-apply plan: no changes
- [x] [PR #4](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/4) "Phase 3 M1: AWS infrastructure (Terraform)" merged as `1d099ed` (2026-12-01, unattended session)
- [x] Flip `enable_custom_domain` default to `true` → [PR #5](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/5), plan "No changes", merged `8b3bada` (2026-12-01)
- [x] Website: stack / data access → static export + React SPA (Vite, React Router, Observable Plot); API not needed for M2–M3
- [x] M2 export step built (`dw-etl export`, schemas, reconciliation, prune, nightly gated by `DW_EXPORT_ENABLED`) → [PR #6](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/6), merged `bbaac97` (2026-12-01). One upload done: run `20261201T124017Z-local`, 1,757 files, 1.41 MB gzipped, verified via CloudFront (2026-12-01)
- [x] M3 web skeleton + headline + methodology → [PR #7](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/7) merged `1ac0736` (2026-12-01). CSP needs no change (Plot `<style>` stripped; csp-check clean)
- [x] Merge PR #6, retarget PR #7 to `main`, merge it (2026-12-01): #6 → `bbaac97`, #7 → `1ac0736` (merge commits); branches deleted locally and on origin
- [x] Web pre-launch fixes → [PR #9](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/9) merged `d48ee3b` (2026-12-01): lead dollars = $87.5B paid on placed claims; methodology §6 same-day wording (0% 1986–91, ≤ 11%/yr after, 2.5% overall); M4 nav hidden (`SHOW_M4_PAGES`); state table ranges + "< 1,000 claims" toggle; byline; "2020–26 (to date)". [Methodology](methodology.md) note updated to match
- [ ] Deploy the site: `web/scripts/deploy.sh --dry-run`, then for real (profile `alex`); check the console on floods.alexkholland.dev
- [x] Export hardening → [PR #8](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/8) merged `af1bf50` (2026-12-01): headline tolerance vs the last published export (ALL/ALL & closed periods ±0.5 pt, 2020-26 ±2.0 pt, claims drop ≤ 1%; exit 3 + `headline_diff` in etl_runs; `--accept-headline-change`), slim public manifest (543 B) + `data/<run_id>/manifest.json` + `public-manifest.json`; website.md status line fixed
- [x] Create the `dw-etl-exporter` access key (2026-12-02 01:24 UTC; 1 active key) → written straight into `/etc/dw-etl.env` on CT 220, now root:etl 0640 (was root:root 0644 with no secrets in it). See [AWS Account](aws-account.md)
- [x] pg_hba: `hostssl dw analyst_ro 192.168.1.22/32 scram-sha-256` on CT 210 (matches the existing hostssl lines; reloaded, 0 rule errors); `analyst_ro` in `~etl/.pgpass`; `docs/architecture.md` updated (2026-12-01)
- [x] Deploy `main` (`af1bf50`) to CT 220 + `pip install` (jsonschema, boto3); `export --dry-run` OK, `--force` → run `20261202T012427Z-e39` live via CloudFront; `DW_EXPORT_ENABLED=true` (2026-12-01)
- [ ] **Rotate the `dw-etl-exporter` access key by 2027-03-02** (90 days)
- [x] Check the 2026-12-02 03:30 UTC nightly (2026-12-02): runs 41/42 success (0 changed), transform 43 skipped (since 35), export 44 skipped ("no new transform"); unit exit 0; live run `20261202T012427Z-e39`
- [ ] When the nightly export fails with exit 3: review `params.headline_diff` in `meta.etl_runs`, then `dw-etl export --accept-headline-change` on CT 220
- [x] Deleted `/etc/dw-etl.env.bak-20261201` (CT 220) and `/etc/postgresql/17/main/pg_hba.conf.bak-20261201` (CT 210) (2026-12-02, authorized)
- [ ] M4 map, disasters, undeclared floods → [PR #11](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/11) merged `fb94f52` (2026-12-02); main deployed to CT 220 (incl. #10's nightly script, no HC_PING_URL yet) and `dw-etl export --force` published run `20261202T162248Z-e45` (with county_period/* and declaration_lag.json). Site deployed 2026-12-02 (`fb94f52`; rollback copy in `web/.deploy-history/20261202T165935Z-fb94f52/`); live CSP check clean on 8 routes.
- [ ] M5 polish + public repo → [PR #13](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/13) "fix: data-as-of date" (stale-tab manifest + hc-ping journal lines) and [PR #14](https://github.com/Alex-K-Holland/data-scraper-warehouse/pull/14) (meta/OG/robots/sitemap/404, Lighthouse CLS fix, README, decisions.md, how-it-was-built.md, docs/dev-brain, MIT LICENSE, CI, `REPO_PUBLIC` flag), both open (2026-12-02). History audit clean (gitleaks + trufflehog 0 findings; no account ID / ping URL in history). See [Phase 3 - Website](phase-3-website.md) → M5
  - [ ] Owner: review + merge #13 and #14; deploy the site (`web/scripts/deploy.sh`); deploy `main` to CT 220 for the hc-ping lines (`git archive HEAD | ssh root@192.168.1.22 'tar -x -C /opt/etl/app && chown -R etl:etl /opt/etl/app'`)
  - [ ] Owner: confirm the MIT licence choice; decide on the personal email in the 12 GitHub-web merge commits (keep, or GitHub "Keep my email private" for future merges)
  - [ ] Owner: make the repo public, then set `REPO_PUBLIC = true` in `web/src/lib/site.ts` and deploy; check the CI badge/run on the public repo
  - [x] CI green on #14 (run 47022064550)
  - [ ] Optional: branch protection on `main` (require CI) once public
- [x] Decide how deploys run under the SCP → manual `web/scripts/deploy.sh` from the workstation (profile `alex`)

## Notes
- Code lives in `~/Projects/data-scraper-warehouse` (package `dw_etl`); the 2026-11-17 `scraper_warehouse` scaffold is superseded.
- Infra recorded 2026-11-18; environment details live in the repo's `docs/architecture.md`.
- Workstation tools in `~/.local/bin` (2026-11-30): Terraform 1.17.2, gitleaks 8.30.1 (checksum/signature-verified; see [AWS Account](aws-account.md) → Tooling).
- `iam simulate-principal-policy` needs `--context-entries ContextKeyName=aws:RequestedRegion,ContextKeyValues=us-east-2,ContextKeyType=string`, otherwise the Region SCP shows every regional action as `explicitDeny` (simulator artifact).
- `aws login` sessions expire; when a command says "session has expired", run `! aws login --profile alex` (`alex-ro` chains from it).
- Workstation exports with the `alex` profile need `botocore[crt]` in the venv (`aws login` credential provider).
