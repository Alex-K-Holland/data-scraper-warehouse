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
| `etl_writer` | yes | DML on `staging`/`core`/`meta` + sequences |
| `analyst_ro` | yes | SELECT on `core`/`mart` |

Default privileges are set `FOR ROLE dw_owner`. New tables only get grants automatically **if they are created as `dw_owner`**, which is why every migration starts with `SET ROLE dw_owner;`.

**Existing tables:**
- `meta.etl_runs`: `run_id` (identity), `source`, `started_at`, `finished_at`, `status` (`running|success|failed`), `rows_loaded`, `params` (jsonb), `error`.

**pg_hba / listen:** `listen_addresses='*'`; only `hostssl` + `scram-sha-256` are allowed.
| Role | Allowed from |
|---|---|
| `dw_migrator`, `analyst_ro` | 192.168.1.206, 192.168.1.221 |
| `etl_writer` | 192.168.1.22 |

Connect from the workstation:
```bash
psql "host=192.168.1.21 dbname=dw user=dw_migrator sslmode=require"
```

**App code:** `src/scraper_warehouse/warehouse/models.py` defines the initial pydantic `ScrapedRecord` (`source_url`, `scraped_at`, `payload`). It maps naturally onto a `staging` row and gets refined per source.

## Backups
- **TrueNAS:** dataset `dw-backups` (subfolders `pgdump/`, `raw/`). It is NFS-shared to `192.168.1.10` only with maproot root, and has daily ZFS snapshots (keep 14).
- **Proxmox:** storage `truenas-dw` mounted at `/mnt/pve/truenas-dw`.
- **pg_dump:** runs nightly at 02:15 via `/etc/cron.d/dw-pgdump` in CT 210 and writes `-Fc` files to `/mnt/backups/dw_YYYY-MM-DD.dump`, with 14-day retention. A test dump was verified.
- **vzdump:** a weekly vzdump of pool `dw` to `truenas-dw` is intended.

> [!warning] Verification gap (MCP check, 2026-11-18)
> - Storage `truenas-dw` is **not registered** in Proxmox. `pve_list_storage` and cluster resources show only `local` and `local-lvm`, and listing `truenas-dw` content returns `storage 'truenas-dw' does not exist`.
> - The node's task log has **no `vzdump` task** in its last ~190 entries.
> - The mp0 paths under `/mnt/pve/truenas-dw/` still resolve, because both CTs are running. Either the NFS share is mounted outside PVE storage config (fstab/manual), or those directories are on the host's **local disk**. If they are local, the dumps and raw archive are not reaching TrueNAS.
> - To check on the host: `findmnt /mnt/pve/truenas-dw`, `pvesm status`, and Datacenter → Backup for the weekly job. See [[tasks]].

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
- **Locale on Debian 13 LXC:** the templates have no locale set, so Postgres initialized as `SQL_ASCII`. The fix was to generate `en_US.UTF-8` and recreate the cluster with `C.UTF-8`. **Do this on any new CT before installing Postgres.**
- **`pct enter`:** commands pasted in the same block after `pct enter <id>` get lost. Enter the CT first, then paste.
- **`pct` is host-only.** It does not exist inside CTs.
- **Passwords in psql:** pass them with psql variables (`:'var'`) so they never appear in shell history.

## Open Decisions
1. **Data source:** not chosen yet (USASpending.gov was only an example).
2. **Star schema** for that source, and the migrations for `staging`/`core`/`mart` (run as `dw_migrator`).
3. **Scheduler** for the ETL in CT 220: systemd timer or cron.
4. **Optional:** S3 export, a `pg_hba` entry for the Tailscale subnet router, the Proxmox firewall.
5. **Backup path:** resolve the `truenas-dw` storage / vzdump gap above.

## Project Structure (scaffolded 2026-11-17)
```
data-scraper-warehouse/
  pyproject.toml          # PEP 621 metadata + deps, installable via `pip install -e .`
  .gitignore
  .venv/                  # local virtual environment (not committed)
  src/scraper_warehouse/
    scraper/              # site-specific scraping modules
    ingestion/            # validation/transform before warehouse load
    warehouse/
      models.py           # pydantic schemas, starting with ScrapedRecord
    query/                # query API/UI layer
  tests/
```
Env management uses stdlib `venv` (poetry is not installed). Core deps: pydantic, sqlalchemy, requests, beautifulsoup4, python-dotenv. Dev deps: pytest, ruff, mypy.
