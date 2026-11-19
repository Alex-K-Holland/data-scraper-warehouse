# Data Scraper & Warehouse Project Context

## Goals
Build a web scraper paired with a structured data warehouse featuring search and query capabilities.

## Working Directory
This repo (`~/Projects/data-scraper-warehouse`) is the working directory: all code, migrations, infra config, and technical docs live here. The Obsidian vault project folder (`dev-brain/02-Projects/data-scraper-warehouse/`) is for notes only (planning, task backlog, scratch notes) — no code or authoritative technical docs there.

## Repo Layout
- `docs/` — technical documentation (`architecture.md`: infra, network, roles, schema, backups, gotchas).
- `infra/` — infrastructure config and scripts for the homelab hosts (cron, systemd units, Postgres config snippets).
- `migrations/` — SQL migrations, applied as `dw_migrator`.
- `src/dw_etl/` — Python ETL package (extract → staging → core → mart).
- `tests/` — pytest suite.

## Primary Directives for Claude
1. When introducing a new target site, log its rate limits, selectors, and API endpoints in `docs/scraping-targets.md` (create it if missing).
2. When modifying database models, update the schema documentation in `docs/architecture.md`.
3. Maintain an active task backlog in `tasks.md` in the vault project folder.

## Environment
Homelab Postgres warehouse (CT 210 `dw-postgres` 192.168.1.21, db `dw`) + ETL container (CT 220 `dw-etl` 192.168.1.22) on Proxmox `lab-node`, backups to TrueNAS. Full details — network, roles, pg_hba, backups, gotchas — in `docs/architecture.md`. Proxmox MCP is read-only (PVEAuditor); never use it to create/modify guests.

## Conventions
- Every migration begins with `SET ROLE dw_owner;` (run as `dw_migrator`).
- No secrets in the repo or vault; passwords live in the user's password manager. Never write passwords, token secrets, or `.pgpass` contents anywhere.
- No Claude attribution/co-author trailers in commits or PRs.
- Homelab Postgres is the system of record; AWS S3 is optional for exports only.
- Keep internal IPs and hostnames out of `README.md` (public-facing); they belong in `docs/architecture.md`.
