# Website (Phase 3)

**Status: stub (M0, 2026-11-30).** Nothing is deployed.

## Architecture (planned)
```
warehouse mart.* ──export step (M2)──▶ static JSON/CSV ──▶ private S3 bucket
                                                            │ (origin access control)
                         browser ◀── CloudFront (HTTPS, ACM cert in us-east-1) ◀┘
                         React SPA (web/, M3–M4)
```
- **Data:** a periodic export of the `mart` views (see `docs/architecture.md` → Database → `mart`)
  to static files; the browser never talks to Postgres.
- **Hosting:** private S3 + CloudFront; infrastructure as code in `infra/aws/` (Terraform).
- **Rules shown on the site:** headline definitions, 1986 cutoff, upper/lower bound,
  designation gaps, small-cell greying; the methodology page is drafted from the project notes.

## Milestones
| | Scope |
|---|---|
| M0 | Scaffolding and guardrails (this stub, repo layout, secret scanning, AWS conventions) |
| M1 | Terraform infra: S3, CloudFront, ACM, DNS |
| M2 | Export step: mart → static files → S3 |
| M3 | React skeleton + headline + methodology page |
| M4 | Map, state/county drill-down, events list |
| M5 | Polish + public repo |

## Open decisions
- Data access: static export only, or an API over `mart` as `analyst_ro` for drill-down.
