# Data Scraper & Warehouse Project Context

## Goals
Build a web scraper paired with a structured data warehouse featuring search and query capabilities.

## Working Directory
This repo (`~/Projects/data-scraper-warehouse`) is the working directory: all code, migrations, infra config, and technical docs live here. The Obsidian vault project folder (`dev-brain/02-Projects/data-scraper-warehouse/`) is for notes only (planning, task backlog, scratch notes) — no code or authoritative technical docs there.

## Repo Layout
- `docs/` — technical documentation (`architecture.md`: infra, network, roles, schema, backups, gotchas).
- `infra/` — infrastructure config: homelab hosts (`bin/`, `systemd/`), the website's Terraform (`infra/aws/`, Phase 3) and a local-dev database bootstrap (`infra/local/`).
- `migrations/` — SQL migrations, applied as `dw_migrator`.
- `src/dw_etl/` — Python ETL package (extract → staging → core → mart; `export/`: mart → static JSON for the website).
- `tests/` — pytest suite.
- `web/` — public website (React SPA, Phase 3); `docs/website.md` is its design doc.
- `analytics/` — read-only analysis SQL (`diagnostics/`, `headline/`) and saved results.
- `.github/workflows/` — CI (ruff, pytest, web lint/typecheck/test/build, gitleaks); actions pinned by SHA, no cloud credentials.
- `.githooks/` — versioned git hooks (`pre-commit`: gitleaks scan of staged changes); enable with `git config core.hooksPath .githooks`.

## Primary Directives for Claude
1. When introducing a new target site, log its rate limits, selectors, and API endpoints in `docs/scraping-targets.md` (create it if missing).
2. When modifying database models, update the schema documentation in `docs/architecture.md`.
3. Maintain an active task backlog in `tasks.md` in the vault project folder.

## Environment
Homelab Postgres warehouse (CT 210 `dw-postgres` 192.168.1.21, db `dw`) + ETL container (CT 220 `dw-etl` 192.168.1.22) on Proxmox `lab-node`, backups to TrueNAS. Full details — network, roles, pg_hba, backups, gotchas — in `docs/architecture.md`. Proxmox MCP is read-only (PVEAuditor); never use it to create/modify guests. The Proxmox host (`lab-node`) is manual-only: no agent SSH to it. The read-only MCP is the agent's view of the host, and it can't list backup volumes. Ask the owner to run host-side checks.

## Conventions
- Every migration begins with `SET ROLE dw_owner;` (run as `dw_migrator`).
- No secrets in the repo or vault; passwords live in the user's password manager. Never write passwords, token secrets, or `.pgpass` contents anywhere.
- No Claude attribution/co-author trailers in commits or PRs.
- Homelab Postgres is the system of record; AWS only hosts the public website (static export of `mart`, Phase 3).
- Keep internal IPs and hostnames out of `README.md` (public-facing); they belong in `docs/architecture.md`.

## AWS (Phase 3 website)
- **Default profile for all reads: `--profile alex-ro`** (role `claude-readonly`: AWS `ReadOnlyAccess` minus reading Terraform state objects; 1 h sessions, chained from `alex`).
- **Profile `alex`** (the `aws login` admin session; no access keys) only for `terraform plan`/`apply` in `infra/aws/` (the providers and backend use it) and for writes the current task explicitly authorizes.
- Default Region **us-east-2**. ACM certificates for CloudFront go in **us-east-1** only (aliased provider).
- AWS commands are **read-only** (`describe*`, `list*`, `get*`, `sts get-caller-identity`, `terraform plan`) unless the current task explicitly allows writes. No `terraform apply`/`destroy`, no `aws ... create/put/delete` otherwise. Show the plan summary and get an explicit go before every apply.
- Never print, log, write to files, or commit access keys, session tokens or other secrets (e.g. no `aws configure export-credentials` output in terminals, files or notes). The account ID is not a secret but stays out of the repo (it lives in the vault note "AWS Account").
- On any AccessDenied / SCP denial: stop and report it. Do not work around it (no other Region, role, profile or service to sidestep the guardrail).
- Project guardrails (SCP): Regions limited to us-east-2, us-east-1, us-west-2; no IAM console users/groups/account aliases; no `iam:*Provider*` (so no GitHub OIDC deploy role). Never activate AWS Organizations "advanced features".
