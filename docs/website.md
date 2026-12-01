# Website (Phase 3)

**Status (2026-12-01):** M0 merged. M1 infrastructure live: `https://floods.alexkholland.dev` serves a placeholder page through CloudFront. Next: M2 (export) and M3 (app).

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

## M1: AWS infrastructure (Terraform, `infra/aws/`)
- **State:** `bootstrap/` creates the state bucket `floods-tfstate-<account_id>` (us-east-2, versioned,
  SSE-S3, TLS-only, `prevent_destroy`); both configurations keep their state there with S3 lockfiles.
- **Hosting:** private bucket `floods-site-<account_id>` with prefixes `site/` and `data/`, read only by
  CloudFront through OAC. One distribution, two origins on the same bucket: default → `site/`
  (origin path `/site`), `/data/*` → bucket root. PriceClass_100, HTTP/2+3, IPv6, HTTPS redirect.
- **Caching:** a custom cache policy honors each object's `Cache-Control` (default 60 s if absent).
  Upload contract: hashed assets `max-age=31536000, immutable`; `index.html` and
  `data/manifest.json` `max-age=60`; `data/<run_id>/*` immutable.
- **SPA routing:** CloudFront Function on the default behavior rewrites extension-less paths to
  `/index.html`; `/data/*` is not rewritten, and missing data files are real 404s.
- **Security headers:** HSTS (1 y, includeSubDomains), nosniff, frame DENY,
  strict-origin-when-cross-origin, strict CSP (`'self'` only; to be tuned in M3).
- **Custom domain:** ACM certificate in us-east-1, DNS-validated through Cloudflare (DNS only,
  grey cloud); attached in a second apply (`enable_custom_domain = true`).
- **Identities:** `dw-etl-exporter` (IAM user, write/delete/list under `data/` only, no keys in
  Terraform) for the M2 export; `claude-readonly` role (profile `alex-ro`) for routine reads.
- Runbook, outputs and rollback: [`infra/aws/README.md`](../infra/aws/README.md).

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
