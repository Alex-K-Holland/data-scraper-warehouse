# Flood claims outside declared disasters

**Live site: [floods.alexkholland.dev](https://floods.alexkholland.dev)**

**Status (December 2026):** data as of Dec 6, 2026 (FEMA claims through mid-Nov 2026). The
homelab pipeline is paused until spring 2027; the site stays live and serves the final export.

An end-to-end data project. A nightly pipeline loads FEMA's public OpenFEMA data (2.7 million
National Flood Insurance Program claims and 70,000 disaster-declaration records) into a
self-hosted PostgreSQL warehouse. There it matches every claim to the flood disaster
declarations covering its county and date. The results are published as static files to a
React site on AWS.

**The finding:** of the 2.3 million NFIP claims since 1986 that can be placed in a county,
**20.7–23.8%** were for losses outside any federally declared flood disaster covering that
county. Those claims account for **6.8–7.8%** of the $87.5 billion paid. The range is a lower
and an upper bound, because FEMA's designation records have gaps (see
[Methodology](https://floods.alexkholland.dev/methodology)).

[![The county map: share of each county's NFIP claims outside a declared flood disaster, 1986 to date](docs/img/map.png)](https://floods.alexkholland.dev/map)

## Architecture

```mermaid
flowchart LR
    FEMA["OpenFEMA API<br/>NFIP Claims v3<br/>Disaster Declarations v2"]
    subgraph HOME["Homelab (Proxmox)"]
        ETL["CT 220 · ETL<br/>Python, nightly systemd timer<br/>ingest → transform → export"]
        PG[("CT 210 · PostgreSQL 17<br/>staging → core (star schema)<br/>→ mart (materialized views)")]
        NAS["TrueNAS<br/>raw archive + pg_dump"]
    end
    subgraph AWS["AWS (Terraform)"]
        S3["S3, private<br/>site/ + data/&lt;run_id&gt;/"]
        CF["CloudFront<br/>OAC, HTTPS, CSP"]
    end
    HC["healthchecks.io<br/>dead-man's switch"]
    WEB["React SPA<br/>(browser)"]

    FEMA -- "HTTPS, incremental" --> ETL
    ETL -- "load + transform (SQL)" --> PG
    PG -- "mart.* as read-only role" --> ETL
    ETL -- "raw payloads" --> NAS
    PG -- "nightly pg_dump" --> NAS
    ETL -- "export: validated JSON,<br/>least-privilege IAM user" --> S3
    ETL -. "start / success / fail" .-> HC
    S3 --> CF -- "static files + JSON" --> WEB
```

1. **Ingest:** each night `dw-etl` pulls OpenFEMA's changed records (watermarked on
   `lastRefresh`) and archives the raw pages. It upserts them into `staging` (JSONB, one row per
   record, change-detected by hash). FEMA republishes the full claims file every month, so a
   reload prunes the old snapshot, with a guard against truncated downloads.
2. **Transform:** SQL builds a star schema in `core`: dimensions for date, location and
   disaster, and facts for claims and designated areas. It then matches each claim to a declaration
   ([rule](docs/decisions.md#1-what-counts-as-a-flood-disaster)) and refreshes four `mart`
   materialized views. The transform is skipped when nothing in `staging` changed.
3. **Export:** reads `mart` in one read-only snapshot and writes about 1,760 JSON files. Before
   anything is uploaded, each file is validated against its JSON Schema and reconciled
   against independent SQL totals. The new headline is also compared with the published one
   ([tolerance guard](docs/decisions.md#7-headline-tolerance-guard)). Then the files are uploaded
   to S3 as an immutable run, followed by a small manifest that points at it.
4. **Site:** a static React app reads the manifest, then the run's files. The browser never
   talks to the database.

Details: [docs/architecture.md](docs/architecture.md) (homelab, roles, schema, backups) and
[docs/website.md](docs/website.md) (export contract, AWS, site).

## Stack

| | |
|---|---|
| Warehouse | PostgreSQL 17 (staging / core / mart / meta schemas, least-privilege roles, TLS + SCRAM) |
| Pipeline | Python 3.13: requests, psycopg 3, pydantic, jsonschema, boto3; systemd timer |
| Hosting (data) | Proxmox LXC containers, TrueNAS (NFS, ZFS snapshots) for backups |
| Hosting (site) | AWS S3 + CloudFront (origin access control, CloudFront Function for SPA routes), ACM, DNS at Cloudflare |
| Infrastructure as code | Terraform (S3 backend with lockfile, two-phase custom domain) |
| Web | React 19, TypeScript, Vite, React Router, Observable Plot, d3-geo (canvas map) |
| Quality | pytest, ruff, Vitest, ESLint, axe-core + Playwright, Lighthouse, gitleaks, GitHub Actions |
| Operations | healthchecks.io dead-man's switch, per-run log in `meta.etl_runs` |

## Key engineering decisions

Each decision is written up as a short entry in [docs/decisions.md](docs/decisions.md).

- **[What counts as a flood disaster](docs/decisions.md#1-what-counts-as-a-flood-disaster).**
  An audit found that the first matching rule let COVID-19 declarations absorb 146,509 claims
  ($8.5 billion), because the pandemic declarations covered every county from 2020 to 2023. Now only
  Major Disaster and Emergency declarations count, with a water-related incident type or a flood
  hazard named in the title. Host-state evacuation emergencies are excluded.
- **[Figures start in 1986](docs/decisions.md#2-headline-figures-start-in-1986).** Before 1986,
  FEMA usually recorded a flood declaration's incident start as the day it was declared, which
  can't contain the flood. Those years are kept in the data but left out of the headline.
- **[A lower and an upper bound](docs/decisions.md#3-a-lower-and-an-upper-bound).** Some
  counties have decades with no designation record at all (Orleans Parish, 1978–1998). Claims
  "outside, declared elsewhere in the state" may reflect missing records, so they separate
  the two bounds.
- **[A static export instead of an API](docs/decisions.md#4-a-static-export-instead-of-an-api).**
  The data changes at most once a night, so the site is static files on S3. There is no public
  path to the database.
- **[Terraform for AWS](docs/decisions.md#5-terraform-with-a-remote-state-bucket).** Every
  resource is in `infra/aws/`, applied only after the plan was reviewed.
- **[Least privilege, and no OIDC](docs/decisions.md#6-least-privilege-iam-and-no-github-oidc).**
  The exporter's IAM user can write only under `data/`. Day-to-day reads use a read-only
  role. An organization SCP forbids creating identity providers, so there is no GitHub OIDC
  deploy role. Deploys run from the workstation, and CI has no cloud credentials.
- **[Headline tolerance guard](docs/decisions.md#7-headline-tolerance-guard).** A nightly
  export that moves the national shares by more than 0.5 points (2 points for the open
  period) is not published. It exits 3 and waits for a person to review it.
- **[Dead-man's switch](docs/decisions.md#8-a-dead-mans-switch-for-the-nightly-run).** The
  nightly job pings healthchecks.io at start and finish. A run that fails, or never starts,
  raises an alert.

## How it was built

The project was planned and reviewed in a Claude project, carried out in Claude Code, and
remembered across sessions in an Obsidian vault. It ran under written guardrails: read-only cloud
access by default, Terraform applied only after plan review, explicit write permissions for
unattended runs, and no secrets ever printed. [docs/how-it-was-built.md](docs/how-it-was-built.md)
describes the workflow, with four cases where review caught a real problem.
[docs/dev-brain/](docs/dev-brain/) holds point-in-time copies of the design notes.

## Repo layout

```
src/dw_etl/        Python package: OpenFEMA client, loader, transform runner, export (+ JSON Schemas)
  transform/       the transform SQL (dimensions, facts, claim matching, mart refresh)
migrations/        SQL migrations V001–V008 (each starts with SET ROLE dw_owner)
tests/             pytest: unit tests; integration tests on a disposable Postgres (env-gated)
analytics/         read-only analysis SQL behind every finding, with saved results
web/               React site (Vite); scripts/ has the CSP, accessibility and deploy scripts
infra/aws/         Terraform: state bucket, S3, CloudFront, ACM, IAM
infra/bin/         nightly job, the dw-etl wrapper, the healthchecks pinger
infra/systemd/     service + timer, example environment file
infra/local/       bootstrap for a local development database
docs/              architecture, website design, decisions, how it was built, notes
.github/workflows/ CI
```

## Run it locally

You don't need the homelab. There are two ways to run it.

**1. The site, on the published data.** Needs Node 22+.

```bash
cd web
npm ci
npm run data:live   # downloads the live data export (~6 MB) into ../.data-export, checking sha256
npm run dev         # http://localhost:5173
```

**2. The whole pipeline, on a throwaway Postgres.** Needs Python 3.11+, Docker or Podman, and
`psql`.

```bash
python -m venv .venv && .venv/bin/pip install -e ".[dev]"
docker run -d --name dw-local-pg -e POSTGRES_PASSWORD=local -p 55433:5432 postgres:17
export PGHOST=localhost PGPORT=55433 PGDATABASE=dw PGSSLMODE=disable PGPASSWORD=local
psql -U postgres -d postgres -c "CREATE DATABASE dw"
psql -U postgres -v ON_ERROR_STOP=1 -f infra/local/bootstrap.sql     # roles, schemas, meta.etl_runs
for m in migrations/V*.sql; do psql -U dw_migrator -v ON_ERROR_STOP=1 -q -f "$m"; done

export PGUSER=etl_writer DW_RAW_DIR=/tmp/dw-raw PYTHONPATH=src
.venv/bin/python -m dw_etl run --dataset declarations         # ~70k records, a few minutes
.venv/bin/python -m dw_etl run --dataset claims               # 2.7M records, 274 pages: 30+ minutes
.venv/bin/python -m dw_etl transform
DW_EXPORT_DSN="user=analyst_ro" .venv/bin/python -m dw_etl export --dest "file://$PWD/.data-export"
(cd web && npm ci && npm run dev)
```

Add `--max-pages N` to `run` to try the pipeline on a sample. A small sample may contain no
claims from 1986 on (the first pages are 1978 losses). The export then fails its schema check
on the empty headline, so use the full load for the export step.

## Testing

```bash
.venv/bin/ruff check . && .venv/bin/python -m pytest      # DB tests skip without their DSNs
(cd web && npm run lint && npm run typecheck && npm test && npm run build)
```

- **Integration tests:** `tests/test_flood_matching.py` runs every migration and the real
  transform on a disposable Postgres. Set `DW_TEST_ADMIN_DSN`; the file header has the
  `docker run` line.
- **Production checks:** `tests/test_marts_prod.py` checks the national figures read-only
  (`DW_VERIFY_DSN`).
- **Site:** `npm run csp-check` and `npm run a11y` run headless Chrome against `npm run preview`.
  The first checks for console errors and CSP violations. The second runs axe (WCAG 2.2 AA)
  on 14 routes in light and dark mode at 375 and 1280 px, and drives the map by keyboard.
- **CI:** GitHub Actions runs ruff and pytest, the web lint, typecheck, tests and build, and
  gitleaks over the full history ([ci.yml](.github/workflows/ci.yml)). Every action is pinned
  by commit SHA, and the workflow has no cloud credentials.

## Cost

About **$0 a month** in cloud costs. The site is a few MB on S3, CloudFront traffic is within
the free tier, and the ACM certificate is free. DNS is at Cloudflare. The healthchecks.io check
is on the free plan. The account has a $20 spend limit with alerts. The warehouse runs on
existing homelab hardware.

## Security notes

- **No secrets in the repo.** A gitleaks pre-commit hook and the CI job scan for them.
  Passwords live in a password manager and `~/.pgpass`. The exporter's access key and the
  healthchecks ping URL live only in a root-owned, `0640` environment file on the ETL host,
  and the key is rotated every 90 days. The AWS account ID is kept out of the repo (`<account_id>`).
- **Database:** TLS-only connections with SCRAM auth, and separate roles for owner, migrations,
  ETL writes and read-only analysis. The export reads as the read-only role.
- **AWS:** a private bucket that only CloudFront can read (OAC), HTTPS only (TLS 1.2+), HSTS,
  and a strict Content Security Policy (`'self'` only, no inline scripts or styles; verified by
  `npm run csp-check`). The exporter can write only under `data/`.
- **Operations:** the cloud account allows only three Regions and no IAM identity providers.
  The AI assistant's default AWS profile is read-only
  ([how-it-was-built.md](docs/how-it-was-built.md#guardrails)).

## License and data

Code: [MIT](LICENSE) © Alex K. Holland.

Data: [FEMA OpenFEMA](https://www.fema.gov/about/openfema/data-sets): the NFIP Redacted Claims
(v3, `/api/open/v3/NfipClaims`) and Disaster Declarations Summaries (v2,
`/api/open/v2/DisasterDeclarationsSummaries`) datasets. As a work of the US government, the
data is in the public domain. This product uses the FEMA OpenFEMA API, but is not endorsed by
FEMA. The Federal Government or FEMA cannot vouch for the data or analyses derived from these
data after the data have been retrieved from the Agency's website(s). The figures are the
author's analysis.
