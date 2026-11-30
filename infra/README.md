# infra/

Infrastructure config, versioned with the code that uses it.

| Path | What | Where it runs |
|---|---|---|
| `bin/` | `dw-etl` wrapper and the nightly `dw-etl-daily.sh` | ETL host (installed to `/usr/local/bin`, `/opt/etl/app`) |
| `systemd/` | `dw-etl-daily` service + timer, non-secret env example | ETL host |
| `aws/` | Terraform for the Phase 3 website (S3 + CloudFront + ACM + Route 53) | AWS — **not created yet** (Phase 3 M1) |

Host details (addresses, roles, backups) are in [`docs/architecture.md`](../docs/architecture.md).
