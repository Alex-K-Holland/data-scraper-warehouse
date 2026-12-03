# infra/

Infrastructure config, versioned with the code that uses it.

| Path | What | Where it runs |
|---|---|---|
| `bin/` | `dw-etl` wrapper, the nightly `dw-etl-daily.sh` and its alerting helper `hc-ping` (healthchecks.io, optional `HC_PING_URL`) | ETL host (installed to `/usr/local/bin`, `/opt/etl/app`) |
| `systemd/` | `dw-etl-daily` service + timer, non-secret env example | ETL host |
| `aws/` | Terraform for the Phase 3 website (S3 + CloudFront + ACM; DNS at Cloudflare) | AWS (created in Phase 3 M1; runbook `aws/README.md`) |
| `local/` | `bootstrap.sql`: roles, schemas and `meta.etl_runs` for a disposable local Postgres (README → Run it locally) | workstation / container |

Host details (addresses, roles, backups) are in [`docs/architecture.md`](../docs/architecture.md).
