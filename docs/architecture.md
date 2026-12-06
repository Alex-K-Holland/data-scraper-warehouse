# Data Warehouse Architecture

Homelab infrastructure recorded 2026-11-18. Container facts verified read-only via the Proxmox MCP on that date; everything else is as reported by the operator. Secrets are deliberately absent: passwords live in the password manager. See also [[tasks]], [[CLAUDE]].

## Overview
- **System of record:** PostgreSQL 17 database `dw` in CT 210 (`dw-postgres`) on Proxmox node `lab-node`.
- **ETL runtime:** CT 220 (`dw-etl`): Python venv, extractor/loader, raw payload archive.
- **Backups:** TrueNAS dataset `dw-backups` over NFS. It holds nightly `pg_dump` files and the raw payload archive, with daily ZFS snapshots.
- **Development:** workstation (192.168.1.206) connects straight to Postgres over TLS.
- AWS S3 is optional and only for exports. It is never the system of record.

Logical data flow:
`[Source API/site] -> CT 220 extractor -> /mnt/raw (raw archive) + staging.* (JSONB) -> core.* (star schema) -> mart.* (materialized views) -> query/analysis`

```mermaid
flowchart LR
    WS["Workstation<br/>192.168.1.206 (Wi-Fi .221)<br/>Tailscale 100.99.2.107"]
    subgraph PVE["Proxmox lab-node 192.168.1.10"]
        PG["CT 210 dw-postgres<br/>192.168.1.21<br/>PostgreSQL 17 · db dw"]
        ETL["CT 220 dw-etl<br/>192.168.1.22<br/>Python ETL"]
    end
    NAS["TrueNAS 192.168.1.209<br/>dataset dw-backups<br/>(pgdump/, raw/)"]

    WS -- "psql hostssl :5432<br/>dw_migrator / analyst_ro" --> PG
    WS -- "SSH / web UI :8006" --> PVE
    ETL -- "hostssl :5432<br/>etl_writer" --> PG
    PG -- "mp0 /mnt/backups → pgdump/" --> NAS
    ETL -- "mp0 /mnt/raw → raw/" --> NAS
```

## Network
- Flat LAN with no VLANs: `192.168.1.0/24`. Gateway and DNS are OPNsense at `192.168.1.1`.
- DHCP comes from OPNsense Dnsmasq, range `.41–.245`. **Static guests must use `.2–.40`.**
- Dnsmasq host reservations:
  - Workstation: `192.168.1.206` (Ethernet `enp7s0`); Wi-Fi fallback `192.168.1.221`
  - TrueNAS: `192.168.1.209`
- Static addresses: Proxmox `192.168.1.10`, CT 210 `.21`, CT 220 `.22`.
- Remote access is through Tailscale (workstation tailnet IP `100.99.2.107`). Remote Postgres traffic would arrive from the **Tailscale subnet router's LAN IP**, which is **not yet allowed** in `pg_hba.conf`.

## Proxmox & MCP
- Node `lab-node`, `https://192.168.1.10:8006`, PVE **9.1.1** (verified). Self-signed TLS.
- Guest storage `local-lvm` (lvmthin). Bridge `vmbr0` is not VLAN-aware.
- Resource pool `dw`; all project guests are tagged `dw`.
- **MCP server:** `proxmox-mcp-server@0.2.0` (version pinned), configured in Claude Code user scope.
  - Token `claude@pve!mcp`, privilege separation ON, role **PVEAuditor on `/`**, so it is read-only.
  - Env: `PVE_READONLY=true`, `PVE_NODE_ALLOWLIST=lab-node`, `PVE_VMID_ALLOWLIST=210,220`, insecure TLS (self-signed).
  - Write access is intentionally not granted. If it is ever needed, create a **separate** token with `PVEVMAdmin` on `/pool/dw` only. Note that `pve_lxc_create` / `pve_vm_create` have **no confirmation gate**.

## Containers
All containers run Debian 13, are unprivileged, and have `nesting=1`, `onboot=1`, tag `dw`, and swap 512 MB. Each has `/root/dw.env` (non-secret IP variables), and the Proxmox host has a copy too.

| CT | Hostname | IP | Cores / RAM / Disk | Role | mp0 (host → CT) |
|---|---|---|---|---|---|
| 210 | dw-postgres | 192.168.1.21/24 | 2 / 4 GB / 40 GB | PostgreSQL 17.12 | `/mnt/pve/truenas-dw/pgdump` → `/mnt/backups` |
| 220 | dw-etl | 192.168.1.22/24 | 2 / 2 GB / 16 GB | Python ETL | `/mnt/pve/truenas-dw/raw` → `/mnt/raw` |

- CT 220: venv at `/opt/etl/.venv`, Linux user `etl`, and `~etl/.pgpass` holds the `etl_writer` credentials (contents are never recorded).
- Bind-mount ownership: in an unprivileged CT, uid N maps to host uid `100000+N`. The host directories are already chowned to match.

## Database
Database `dw` in cluster `17/main`, encoding `UTF8`, locale `C.UTF-8`.

**Schemas** (all owned by `dw_owner`; `public` is revoked from `PUBLIC`):
| Schema | Purpose |
|---|---|
| `staging` | Raw JSONB payloads + load metadata |
| `core` | Star schema: dimensions and facts |
| `mart` | Materialized views for analysis |
| `meta` | Run logs, watermarks |

**Roles:**
| Role | Login | Privileges |
|---|---|---|
| `dw_owner` | NOLOGIN | Owns all objects |
| `dw_migrator` | yes | Member of `dw_owner`; runs DDL/migrations |
| `etl_writer` | yes | DML on `staging`/`core`/`meta` + sequences; `USAGE` on `mart` + `MAINTAIN` on the mart MVs (V006, refresh only) |
| `analyst_ro` | yes | SELECT on `core`/`mart` |

Default privileges are set `FOR ROLE dw_owner`. New tables only get grants automatically **if they are created as `dw_owner`**, which is why every migration starts with `SET ROLE dw_owner;`.

**Existing tables:**
- `meta.schema_migrations`, `meta.watermarks` (V001).
- `meta.etl_runs` was created before V001 (its DDL is not in `migrations/`). V003 widened its status check to allow `skipped`.
- `staging.openfema_raw` (V001): one row per `(dataset, source_id)`, JSONB payload + sha256 hash.
- `staging.openfema_seen` (V002): ids read by an in-progress full load; emptied when it completes.
- `core` (V001): `dim_date`, `dim_location`, `dim_disaster`, `fct_disaster_area`, `fct_nfip_claim`.
  - `dim_location`: one row per `fips5`; county `000` = statewide (`is_statewide`, false for `00000`). Built from declarations, counties seen only in claims, and statewide rows for states with county-less claims. Unknown member `00000` (state `UN`, `Unknown`, V004) holds claims with no resolvable location.
  - `fct_nfip_claim.location_key` is NOT NULL (V004).
  - `fct_nfip_claim.match_status` (V006, NOT NULL, filled by `04_fct_nfip_claim`): `matched` | `outside_state_declared` | `outside_undeclared` | `no_county`, plus `state_disaster_key` (FK `dim_disaster`, set only for `outside_state_declared`). CHECKs tie `matched` to `disaster_key IS NOT NULL` and `outside_state_declared` to `state_disaster_key IS NOT NULL`. See Claim -> disaster match.
  - `ref_incident_type` (V005): one row per OpenFEMA incident type with `is_flood_relevant` (+ `note`). Seeded with all 28 types present on 2026-11-30; changed only by migrations (`etl_writer` has SELECT only). `dim_disaster.incident_type` has an FK to it.
  - `dim_disaster.is_flood_relevant` / `flood_relevance_reason` (`'incident_type'` | `'title'` | `'excluded_title'` (V007) | NULL), V005, filled by `02_dim_disaster`. CHECK: `is_flood_relevant` is true exactly for `incident_type` / `title`. See Claim -> disaster match.
- `mart` (website layer, V006 unless noted). Default privileges grant SELECT to `analyst_ro` (set by hand at install, restated in V005; V006 also grants SELECT on all of `mart`). Views and MVs are DDL and live in migrations. `etl_writer` has `USAGE` on `mart` and `MAINTAIN` on each MV (PG 17), so the transform can refresh them without owning them; it has no other privileges there. Definitions shared by the MVs come from `fct_nfip_claim.match_status`: **matched**; **outside** = `outside_state_declared` + `outside_undeclared` (not matched, location has a county); **no_county** = statewide `000` rows and the Unknown member `00000`. **Upper** outside share = both outside statuses / (matched + both outside) = the original headline; **lower** = `outside_undeclared` / the same denominator. Periods by loss date (V009, 2026-12-06): `1986-89`, then one per decade (`1990s`, `2000s`, `2010s`, `2020s`, `2030s`, …), computed from the loss year; the **open** period ("to date") is the decade of the latest loss year and is decided by the export and the site, not stored (before V009 the 2020s were the fixed label `2020-26`, so a 2027 loss would have been filed there); **loss years before 1986 are unreliable** (see Early incident dates below), so MVs that keep them flag `is_reliable_period = year >= 1986`.

  | Object | Kind | Grain | Notes |
  |---|---|---|---|
  | `mv_outside_state_period` | MV | state × period, plus `ALL` rollups (state, period, national) | Loss years 1986+ only; periods as above (recreated by V009, same columns, index and grants). `claims`, `matched`, `outside_state_declared`, `outside_undeclared`, `no_county`; `pct_outside_upper_claims/_paid`, `pct_outside_lower_claims/_paid`, `pct_no_county`, `is_small_cell` (claims < 100); `paid_total/matched/outside_state_declared/outside_undeclared/no_county`; `avg_paid_matched/outside_state_declared/outside_undeclared`. The upper share equals the headline query (`analytics/headline/01_…sql`), except that cells with no outside claims show 0 for outside $ and the $ share where the query gives NULL (decided 2026-11-30: 0% is the right share there). Unique (`state`, `period`). |
  | `mv_county_year_flood` | MV | county (`fips5`) × year | All years, `is_reliable_period`, `in_designation_gap` (V007: any day of the year inside a gap of the county). Claims/paid by loss year: `claims`, `matched`, `outside_state_declared`, `outside_undeclared`, `paid_total/matched/outside_state_declared/outside_undeclared`; `flood_declarations` = distinct flood-relevant declarations designating the county, by the area's declaration year. County `000` and `00000` excluded (no_county is n/a at this grain). Unique (`fips5`, `year`); indexes (`state_code`, `year`), (`year`). |
  | `mv_disaster_county_claims` | MV | `disaster_number` × `fips5` | Matched claims only: `claims`, `paid`. Unique (`disaster_number`, `fips5`); indexes `fips5`, `state_code`. |
  | `mv_undeclared_flood_events` | MV | `fips5` × `loss_date` | Outside claims (both statuses, `match_status` column; one status per county × date), groups with ≥ 10 claims; all years, `is_reliable_period`, `in_designation_gap` (V007: loss date inside a gap of the county). **Website default: `match_status = 'outside_undeclared' AND is_reliable_period`.** `claims`, `paid`, `avg_paid`, `state_disaster_number`/`state_disaster_title` (the in-state declaration, `outside_state_declared` only), nearest flood-relevant declaration designating the county (`nearest_disaster_number`, `nearest_title`, `gap_days` to its window `begin .. coalesce(end, begin + 30)`, before or after; ties DR, earliest declared, number; NULL if none). Unique (`fips5`, `loss_date`); indexes (`state_code`, `loss_year`), `loss_year`, `nearest_disaster_number`, `state_disaster_number`. |
  | `v_disaster_claims` | view (V002) | declaration | Matched claims and paid per declaration; V006 appended `is_flood_relevant`, `flood_relevance_reason`, `incident_begin_date`, `incident_end_date`. |
  | `v_state_incident_types` | view (V002) | state × incident type | Declaration counts. |
  | `v_designation_gaps` | view (V007) | county × gap | **The** designation-gap definition (used by both MVs' `in_designation_gap` and `analytics/headline/04_…sql`; since V008 each MV reads it once via `WITH g AS MATERIALIZED` and LEFT JOINs, because a correlated lookup re-ran the view per row and made refreshes take minutes): counties (`county_fips <> '000'`) with ≥ 1,000 claims (all loss years) and ≥ 10 years (3,653 days) within 1978-01-01 .. today without any designation record (any declaration type) in `fct_disaster_area`. Columns `fips5`, `state_code`, `county_name`, `claims_all_years`, `gap_start`, `gap_end` (designation dates or the 1978-01-01 / today bounds), `open_ended`, `gap_years`; a date is in the gap if `gap_start < date < gap_end`. Report/flag only: nothing fills gaps. On 2026-11-30: 169 gaps in 155 counties (Orleans 1978-01-01 → 1998-09-23). |
  | `v_data_freshness` | view | OpenFEMA dataset | `last_successful_ingest` (incremental runs that found nothing count: the check is the freshness), `fema_last_refresh` (`meta.watermarks`), `last_successful_transform`, `staging_records`, `core_rows`. Reads `meta`/`staging` with the owner's rights, so `analyst_ro` sees only these aggregates. |

  `v_county_year_summary` (V002/V004) was dropped in V006: superseded by `mv_county_year_flood`, nothing consumed it.
  **Reconciliation:** `mv_outside_state_period` ALL/ALL + pre-1986 claims = `fct_nfip_claim` (claims and `total_paid`); `mv_county_year_flood` + claims at county `000`/`00000` = `fct_nfip_claim`; `mv_disaster_county_claims` = matched claims. Checked in `tests/test_flood_matching.py` (synthetic) and, after a deploy, `tests/test_marts_prod.py` (`DW_VERIFY_DSN`, read-only).
- `meta.etl_runs`: `run_id` (identity), `source`, `started_at`, `finished_at`, `status` (`running|success|failed|skipped`), `rows_loaded`, `params` (jsonb), `error`. `source` is free text: a dataset name, `transform`, or `export` (website export, Phase 3 M2; `params`: `run_id`, `dest`, `data_as_of`, `files`, `bytes`, `gzip_bytes`, `largest`, `pruned_runs`; `rows_loaded` NULL). The transform's change check ignores `transform` and `export` rows. `analyst_ro` has no access to `meta`, so a workstation export runs unlogged. A failed export whose headline moved outside tolerance also records `params.headline_diff`; an accepted one `params.headline_change_accepted`.

**pg_hba / listen:** `listen_addresses='*'`; only `hostssl` + `scram-sha-256` are allowed.
| Role | Allowed from |
|---|---|
| `dw_migrator` | 192.168.1.206, 192.168.1.221 |
| `analyst_ro` | 192.168.1.206, 192.168.1.221, 192.168.1.22 (CT 220, website export; added 2026-12-01) |
| `etl_writer` | 192.168.1.22 |

Connect from the workstation:
```bash
psql "host=192.168.1.21 dbname=dw user=dw_migrator sslmode=require"
```

## Backups
- **TrueNAS:** dataset `dw-backups` (subfolders `pgdump/`, `raw/`). It is NFS-shared to `192.168.1.10` only with maproot root, and has daily ZFS snapshots (keep 14).
- **Proxmox:** storage `truenas-dw` (NFS, `192.168.1.209:/mnt/hdd-pool/dw-backups`) mounted on the host at `/mnt/pve/truenas-dw`, and bind-mounted into both CTs (`pgdump/` -> CT 210 `/mnt/backups`, `raw/` -> CT 220 `/mnt/raw`).
- **pg_dump:** runs nightly at 06:00 UTC via `/etc/cron.d/dw-pgdump` in CT 210 and writes `-Fc` files to `/mnt/backups/dw_YYYY-MM-DD.dump`, with 14-day retention. A test dump was verified.
- **vzdump:** job `backup-2f2d106e-ab59` backs up pool `dw` (CT 210, CT 220) to `truenas-dw` every Sunday at 05:00 host time (zstd, snapshot mode, keep-weekly=4). It was verified on the host on 2026-12-03:
  - the 2026-11-29 run finished OK and wrote `vzdump-lxc-210-…tar.zst` (1.33 GB) and `vzdump-lxc-220-…tar.zst` (401 MB);
  - the 2026-11-26 manual archives were pruned as expected (same ISO week);
  - the bind mounts (`mp0`) are excluded by design, because their data is already on TrueNAS.
- **The read-only MCP token can't list backup volumes:** `pve_list_backups` and `pve_storage_content` return nothing for `truenas-dw`, even though the archives exist. Check backups on the host or in the web UI.
- **Schedule (both containers on UTC):** ETL 03:30, then `pg_dump` 06:00, so each dump includes that night's load. Nothing enforces the ordering: an ETL run longer than 2.5 h would be captured partway.

> [!note] Backup path fixed and verified 2026-11-25
> - `truenas-dw` is registered in Proxmox (type `nfs`, active).
> - `findmnt` shows nfs4 from TrueNAS in both CTs; `postgres` can write to `/mnt/backups` and `etl` to `/mnt/raw`.
> - The first dump containing the OpenFEMA load was test-restored on 2026-11-26 (below).

**Restore test (2026-11-26):** `dw_2026-11-26.dump` (461 MiB, `-Fc`) was restored into a scratch database in CT 210 in **4m41s**: pg_restore exit 0, no errors or warnings, ~6.4 GB restored. Row counts matched `dw` exactly (no ETL runs had happened since the dump): `dim_date` 31,411; `dim_disaster` 5,288; `dim_location` 3,325; `fct_disaster_area` 70,607; `fct_nfip_claim` 2,731,064; `meta.etl_runs` 17; `staging.openfema_raw` 2,801,671. The scratch database was then dropped. To repeat it (in CT 210, as root):
```bash
su postgres -c "createdb dw_restore_test"
time su postgres -c "pg_restore --no-owner -d dw_restore_test /mnt/backups/dw_YYYY-MM-DD.dump"
# compare count(*) of core.* and meta.etl_runs against dw, then:
su postgres -c "dropdb dw_restore_test"
```
Without `--exit-on-error`, pg_restore continues past errors and reports them at the end; this flag takes no argument.

## Access Control
- On the flat LAN, OPNsense does **not** filter traffic between the workstation and the CTs. **`pg_hba.conf` is the primary control.**
- There are no WAN port-forwards for 5432 or 8006.
- The Proxmox per-CT firewall is optional and not enabled. Before enabling it, add a datacenter allow rule for 8006/22 from the workstation so you don't lock yourself out.
- The MCP token is read-only (see [[#Proxmox & MCP]]).

## Conventions
- Every migration begins with `SET ROLE dw_owner;`.
- No secrets in the repo or vault. Passwords live in the password manager.
- No Claude attribution or co-author trailers in commits or PRs.
- Homelab Postgres is the system of record. AWS S3 is optional and for exports only.

## Gotchas / Lessons
- **`pvesm add` failed silently on day 1 (placeholder export path).** The bind mounts still worked because `/mnt/pve/truenas-dw` existed as a plain directory on the host's root disk, so dumps and raw pages went to local disk until 2026-11-25. After any storage change, check `pvesm status` on the host and `findmnt` inside each CT: a writable path proves nothing.
- **Locale on Debian 13 LXC:** the templates have no locale set, so Postgres initialized as `SQL_ASCII`. The fix was to generate `en_US.UTF-8` and recreate the cluster with `C.UTF-8`. **Do this on any new CT before installing Postgres.**
- **`pct enter`:** commands pasted in the same block after `pct enter <id>` get lost. Enter the CT first, then paste.
- **`pct` is host-only.** It does not exist inside CTs.
- **Passwords in psql:** pass them with psql variables (`:'var'`) so they never appear in shell history.

## Pipeline (OpenFEMA, added 2026-11-25)
Source details: [[scraping-targets]]. Package `src/dw_etl/`, deployed to `/opt/etl/app` (editable install in `/opt/etl/.venv`).

`API page -> gzip archive -> pydantic validate -> staging.openfema_raw -> transform/*.sql -> core -> mart views`

- **CLI:** `python -m dw_etl run --dataset {declarations,claims} [--full|--incremental] [--max-pages N]` (incremental is the default; no watermark means full) and `python -m dw_etl transform [--force]`. Connection uses `PG*` env vars + `.pgpass`.
- **Commits:** each page commits data and `params.next_skip` together. An interrupted run resumes from the last committed page, reusing its `run_id`.
- **Concurrency:** a session advisory lock per dataset and one for transform. A second run logs "skipping" and exits 0.
- **Rejects:** records failing validation are logged and counted in `etl_runs.params.rejects`; they are not staged but stay in the raw archive.
- **`rows_loaded`** counts new or changed staging rows, not rows read (`params.records`).
- **Declarations incremental:** `lastRefresh` > watermark minus 1 day.
- **Claims incremental:** no per-record `lastRefresh`. If `lastDataSetRefresh` is not newer than the watermark, nothing is fetched; otherwise a full snapshot runs. The claims watermark holds `lastDataSetRefresh`.
- **Snapshot pruning:** a completed full load **deletes** staging rows absent from the new snapshot (ids are reassigned on reload), and the transform then removes the matching facts. It fails without deleting if fewer than 99% of the catalog records were read, or if claims were reloaded mid-run; it refuses to prune (logs a warning, keeps all rows, sets `params.prune_refused`) if the new snapshot has fewer than 95% of the previous snapshot's rows. The previous size is `params.snapshot_rows` of the last successful full load that recorded one (refused loads do not record it); before any run recorded one, it is the staging rows that existed when the run started.
- **Transform skip:** `transform` does nothing and logs a `skipped` row (`params.since_run`) if the last non-skipped transform succeeded and no ingestion run unfinished at its start has changed staging since (`rows_loaded` + `params.pruned` = 0; `export` rows are ignored). A failed or orphaned last transform always reruns. Use `--force` after changing `transform/*.sql` with no new data.
- **Transform order:** `01_dim_location`, `02_dim_disaster`, `03_fct_disaster_area`, `04_fct_nfip_claim`. Each file is one idempotent transaction and only rewrites changed rows. **Last step: refresh every materialized view in `mart`** (found in `pg_matviews` at run time; `CONCURRENTLY` when populated with a plain unique index, which all V006 MVs have, so readers are never blocked), one transaction per MV; seconds per MV go in the run's `params.mart_refresh_s`. It runs whenever the transform runs (including `--force`), not when it logs `skipped`. A refresh failure fails the run (core is already committed), so the next nightly run redoes everything. Before V006 is applied the step is a no-op.
- **Claim location:** `countyCode` (5-digit FIPS) when present. Claims with no county code go to the state's statewide `dim_location` row (`<state FIPS>000`), which `01_dim_location` creates if missing; state FIPS is looked up from existing `dim_location` rows by postal code. Anything still unresolved (state `UN`, ~16k; or a code with no `dim_location` row) goes to the Unknown member `00000` and is not matched to a disaster.
- **Claim -> disaster match** (`04_fct_nfip_claim`): same county and loss date within the incident period, inclusive (begin + 30 days if no end), considering **only flood-relevant declarations**; among those, DR preferred, then earliest declared, then lowest disaster number. Statewide (`000`) declarations do not match county claims, and statewide claims (no county code) are not matched, since `000` declarations include tribal areas. Claims on the Unknown member `00000` are not matched.
- **Flood-relevant declaration** (V005, computed in `02_dim_disaster`): `declaration_type` is DR or EM, **and** either the incident type is flagged in `core.ref_incident_type` (Flood, Hurricane, Severe Storm, Coastal Storm, Tropical Storm, Tropical Depression, Typhoon, Dam/Levee Break, Mud/Landslide, Tsunami; reason `incident_type`) or the title matches, case-insensitive with word boundaries, `\m(flood(s|ing)?|mudslides?|mudflows?|debris flows?|landslides?|storm surge|levees?|dam (break|failure)|tsunami|tidal|seismic (sea )?waves?|ice jams?|snow ?melt|coastal storms?|typhoons?|hurricanes?|tropical storms?)\M` (reason `title`; `\m \M` keep "dam" from matching "damage"; "heavy rain(s)" is deliberately not a term). FM never qualifies. **Exclusion (V007), overriding both inclusions:** a title matching `\mevacuat` (case-insensitive) is **not** flood-relevant, with reason `excluded_title` (set only when the declaration would otherwise have qualified). This removes the 41 Hurricane Katrina host-state evacuation EMs (2005, e.g. EM-3262 NY), which carry the storm's incident type and matched claims in states the storm never reached. Pre-landfall hurricane/tropical-storm EMs without an in-state DR are deliberately kept (`analytics/headline/05_evacuation_declarations.sql`). Before 2026-11-30 claims were matched against all types, so COVID-19 (Biological) DRs, whose incident periods run to 2023-05-11, captured 146,509 claims and displaced flood declarations for 110,653 of them (vault: Match Audit 2026-11-30).
- **Match status** (V006, `04_fct_nfip_claim`): `matched` if the county match above found a declaration. Otherwise `no_county` if the location has no county (`county_fips = '000'`: statewide or `00000`; no state check). Otherwise `outside_state_declared` if a flood-relevant DR/EM declared in the **same state** (any designated area, statewide `000` included) has a window `begin .. coalesce(end, begin + 30)` covering the loss date, inclusive; `state_disaster_key` is that declaration, by the same tiebreak (DR, earliest declared, number). Otherwise `outside_undeclared`. `outside_state_declared` is either a county that really was not designated or a gap in FEMA's designated-area records (e.g. Orleans Parish has no area rows before 1998-09, so the May 1995 flood DR-1049 does not designate it). On 2026-11-30, 71,767 of the 547,745 outside claims from 1986 on (13.1%; 12.5% of outside $) were `outside_state_declared` (`analytics/headline/03_designation_gaps.sql`; counties with 10+ year designation gaps: `04_designation_coverage_gaps.sql`). Nothing fills the gaps; the website reports the upper and lower bounds.
- **Early incident dates are unreliable:** for flood-relevant DR/EM declared through 1982, 86–100% record `incident_begin_date` = `declaration_date` with a zero-day window, which cannot contain the flood. The share falls to 26–45% in 1983–85 and is 0% from 1986 (`analytics/diagnostics/08_incident_date_reliability.sql`). Claim match rates for loss years before ~1986 reflect this, not an absence of declarations. Nothing in the pipeline adjusts for it.
- **Unknown incident type = transform failure:** `02_dim_disaster` raises (`incident type(s) not in core.ref_incident_type: …`) if staging holds a type missing from `ref_incident_type`. The file rolls back and 03/04 do not run, so the run is `failed` and nothing downstream refreshes until a migration adds the type (`is_flood_relevant` true/false). After any `ref_incident_type` change, run `dw-etl transform --force`: a migration alone does not change staging, so the nightly transform would skip.

**Scheduling (CT 220):** `dw-etl-daily.timer` at 03:30 container time (UTC) runs `infra/bin/dw-etl-daily.sh`, which calls each step through `dw-etl` (failure alerting: see Alerting). Units are in `infra/systemd/`; non-secret env is `/etc/dw-etl.env` (see `dw-etl.env.example`).

**Manual runs (CT 220):** use `dw-etl <args>` (`/usr/local/bin/dw-etl`, source `infra/bin/dw-etl`), e.g. `dw-etl transform --force`. Run as root it re-executes as `etl`; it then loads `/etc/dw-etl.env` (the units' `EnvironmentFile`, values taken literally), sets `HOME=/home/etl` (for `.pgpass`), and runs `python -m dw_etl "$@"` from `/opt/etl/app` with `exec`, so signals reach Python. A plain `runuser -u etl -- python -m dw_etl ...` fails: it has no `PG*` env and the wrong `HOME`. The wrapper is installed as a root-owned copy, not a symlink, because root runs it and `/opt/etl/app` is owned by `etl`. Re-install it after a deploy that changes it:
```bash
ssh root@192.168.1.22 'install -o root -g root -m 0755 /opt/etl/app/infra/bin/dw-etl /usr/local/bin/dw-etl'
```

**Deploy** (CT 220 has no rsync; then re-install `dw-etl` if it changed, see Manual runs):
```bash
git archive HEAD | ssh root@192.168.1.22 'tar -x -C /opt/etl/app && chown -R etl:etl /opt/etl/app'
```

**Progress:**
```bash
ssh root@192.168.1.22 'journalctl -u dw-claims-backfill -n 20 --no-pager'
psql "host=192.168.1.21 dbname=dw user=dw_migrator sslmode=require" -c "select run_id, source, status, started_at, finished_at, rows_loaded, params->>'records' as records_read, params->>'rejects' as rejects, error from meta.etl_runs order by run_id desc limit 5"
```

**Raw archive:** `/mnt/raw/openfema/<dataset>/<run_id>/page_<skip>.json.gz`.

## Alerting
Healthchecks.io dead-man's switch for the nightly run (optional; added 2026-12-02). `dw-etl-daily.sh` reports each night to the check whose ping URL is `HC_PING_URL` in `/etc/dw-etl.env` (no URL: no pings, nothing else changes).
- `<url>/start` before the first step; `<url>` when every step exited 0; `<url>/fail` otherwise, POSTing a summary (failed steps with exit codes) and the last ~10 KB of the run's output. Start and finish share a `?rid=` UUID, so healthchecks.io shows the run's duration.
- Export **exit 3** (headline outside tolerance) is a failure: the summary names it and quotes the export's diff line (`headline outside tolerance vs published run …`). Fix: review `params.headline_diff`, then `dw-etl export --accept-headline-change`.
- **A missed night** (timer, host or container down, the script hung past the check's grace time) is caught by the check's schedule: configure it as cron `30 3 * * *` UTC with a grace time above the longest run (the transform takes ~6 min; 1 h is safe).
- Pings come from `infra/bin/hc-ping` (system `/usr/bin/python3`, standard library only; CT 220 has no curl), so a broken venv or deploy is still reported. 10 s timeout, 3 retries 2 s apart, no retries on 4xx other than 429; it **always exits 0**, so a monitoring outage never fails the job. Each ping that gets through logs one journal line (`hc-ping: start sent`, `hc-ping: success sent`, `hc-ping: fail sent`); it never prints the URL (anyone with it can ping the check).
- The output still goes to the journal; the script also tees it into a temp file (`mktemp`, removed on exit) for the tail. The script is bash now (arrays, `PIPESTATUS`).
- Tests: `tests/test_healthcheck.py` (fake `dw-etl` via `DW_ETL`, local HTTP server).

## Open Decisions
1. **Backups (optional):** alerting for the weekly vzdump (a healthchecks.io check from a hook script or webhook target), audit rights for the MCP token to list backups, a vzdump test restore, an off-site copy.
2. **Optional:** S3 export, a `pg_hba` entry for the Tailscale subnet router, the Proxmox firewall.
