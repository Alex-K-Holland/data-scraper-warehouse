# data-scraper-warehouse

> **Status: infrastructure complete, data source TBD.** The warehouse, ETL host, roles, and backups are in place; the first data source (and its star schema) has not been chosen yet.

A web scraper / API extractor paired with a self-hosted PostgreSQL data warehouse, built for searching and querying the collected data. Raw payloads are archived as-is, loaded into a JSONB staging layer, modeled into a star schema, and exposed through materialized views for analysis.

## Architecture

Everything runs in a homelab: two unprivileged LXC containers on a Proxmox node, with backups on a TrueNAS NFS share. The homelab Postgres database is the system of record; cloud object storage (S3) is optional and used only for exports.

```mermaid
flowchart LR
    WS["Workstation"]
    subgraph PVE["Proxmox node"]
        PG["dw-postgres<br/>PostgreSQL 17 · db dw"]
        ETL["dw-etl<br/>Python ETL"]
    end
    NAS["TrueNAS<br/>dataset dw-backups<br/>(pgdump/, raw/)"]

    WS -- "psql over TLS<br/>dw_migrator / analyst_ro" --> PG
    WS -- "SSH / web UI" --> PVE
    ETL -- "TLS<br/>etl_writer" --> PG
    PG -- "nightly pg_dump → pgdump/" --> NAS
    ETL -- "raw payload archive → raw/" --> NAS
```

**Data flow**

```
source API/site → extractor (dw-etl) → raw archive + staging.* (JSONB) → core.* (star schema) → mart.* (materialized views) → query/analysis
```

| Schema | Purpose |
|---|---|
| `staging` | Raw JSONB payloads + load metadata |
| `core` | Star schema: dimensions and facts |
| `mart` | Materialized views for analysis |
| `meta` | ETL run logs, watermarks |

Access is split across least-privilege roles: `dw_owner` (owns all objects, no login), `dw_migrator` (DDL/migrations), `etl_writer` (DML for loads), and `analyst_ro` (read-only on `core`/`mart`). Connections are TLS-only with SCRAM authentication.

See [`docs/architecture.md`](docs/architecture.md) for full details.

## Tech Stack

- **Database:** PostgreSQL 17
- **ETL:** Python 3 (venv) — requests, BeautifulSoup, pydantic, SQLAlchemy, python-dotenv
- **Dev tooling:** pytest, ruff, mypy
- **Infrastructure:** Proxmox VE (Debian 13 LXC containers), TrueNAS (NFS + ZFS snapshots)
- **Backups:** nightly `pg_dump` (14-day retention) and raw payload archive on TrueNAS
- **Optional:** AWS S3 for exports

## Repo Layout

```
docs/          technical documentation
infra/         infrastructure config: homelab hosts, website Terraform (infra/aws/)
migrations/    SQL migrations (each starts with SET ROLE dw_owner;)
src/dw_etl/    Python ETL package
tests/         pytest suite
web/           public website (React SPA, in progress)
analytics/     read-only analysis SQL and saved results
```

## Configuration

Copy `.env.example` to `.env` and fill in connection settings. Passwords are never stored in the repo — the ETL reads them from `~/.pgpass`.

## Secret scanning

A versioned pre-commit hook (`.githooks/pre-commit`) runs [gitleaks](https://github.com/gitleaks/gitleaks) (v8.19+) on the **staged** changes and blocks the commit if it finds a secret (findings are redacted in the output). It fails closed: without `gitleaks` on `PATH` the commit is blocked too.

```bash
git config core.hooksPath .githooks   # once per clone
gitleaks version                       # must be on PATH
```

Scan the whole history manually with `gitleaks git --redact .`. Bypassing the hook (`git commit --no-verify`) is for confirmed false positives only; prefer a `.gitleaksignore` entry with the finding's fingerprint.
