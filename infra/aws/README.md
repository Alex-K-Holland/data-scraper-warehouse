# infra/aws — website infrastructure (Terraform)

Phase 3 M1. Private S3 bucket → CloudFront (OAC) → `floods.alexkholland.dev`, plus the exporter
user (M2) and a read-only role for routine inspection. Design: [`docs/website.md`](../../docs/website.md).

**Status (2026-12-01): live.** Both phases applied; `https://floods.alexkholland.dev` serves the
placeholder page. `enable_custom_domain` now defaults to `true`, so a plain `terraform plan` matches
the live distribution ("No changes", 2026-12-01).

```
bootstrap/   state bucket floods-tfstate-<account_id> (its own state lives in it: bootstrap/terraform.tfstate)
main/        everything else (state: main/terraform.tfstate)
```

Versions: Terraform `~> 1.17`, hashicorp/aws `~> 6.74` (lock files committed). Providers: `aws`
(us-east-2) and `aws.us_east_1` (ACM only). Default tags: `project=floods`, `managed_by=terraform`,
`repo=data-scraper-warehouse`.

## Auth
Both configurations use the AWS CLI profile **`alex`** (an `aws login` session, no access keys):
`aws login --profile alex`, then run Terraform. The provider and the S3 backend read the session
directly (tested with Terraform 1.17.2 / aws 6.74.0). Routine reads use **`alex-ro`** (role
`claude-readonly`, chained from `alex`), which cannot read state objects. See `CLAUDE.md` → AWS.

## State
- Bucket `floods-tfstate-<account_id>` (us-east-2): versioned, SSE-S3, Block Public Access,
  BucketOwnerEnforced, TLS-only policy, noncurrent versions expire after 90 days, `prevent_destroy`.
- Locking: S3 lockfile (`use_lockfile = true`), no DynamoDB.
- Backends use **partial configuration**: the bucket name contains the account ID, which stays out
  of the repo. Pass it at init:

```bash
B=floods-tfstate-$(aws sts get-caller-identity --profile alex-ro --query Account --output text)
terraform -chdir=infra/aws/main init -backend-config="bucket=$B"
```

No state, plan or `.tfvars` files are committed (`.gitignore`). Save plans outside the repo (or not at all).

## Bootstrap (once; already done 2026-11-30)
1. `cd bootstrap && terraform init && terraform apply` — with local state (backend.tf absent).
2. Add `backend.tf` (in git) and migrate: `terraform init -migrate-state -backend-config="bucket=$B"`.
3. Delete the leftover local `terraform.tfstate*`. `terraform plan` must show no changes.

## Main
```bash
cd infra/aws/main
terraform init -backend-config="bucket=$B"
terraform plan                       # enable_custom_domain = true (default since 2026-12-01)
```

**Two-phase custom domain** (DNS is in Cloudflare, not managed here):
1. `enable_custom_domain = false`: bucket, OAC, distribution on `*.cloudfront.net`, ACM certificate
   requested in us-east-1. Outputs `certificate_validation_records` and `distribution_domain_name`.
2. In Cloudflare, **DNS only (grey cloud)**: the validation CNAME, and `floods` CNAME →
   `<distribution>.cloudfront.net`. Wait until ACM shows `ISSUED`.
3. `enable_custom_domain = true`: `aws_acm_certificate_validation` + alias + viewer certificate
   (`sni-only`, `TLSv1.2_2021`). Expected plan: 1 to add, 1 to change (distribution), 0 to destroy.
   The default is now `true` (flipped after go-live; the code-only change planned "No changes").
   A fresh environment would run step 1 with `-var enable_custom_domain=false`.

Done 2026-12-01: ACM `ISSUED` 12:17 UTC; plan 2 was exactly 1 add / 1 change / 0 destroy; the
distribution redeployed in ~3 min. The site bucket policy is built with `jsonencode` from the
distribution ARN rather than an `aws_iam_policy_document` data source: a data source that reads
the distribution is deferred to apply time whenever the distribution has pending changes, so
every distribution update also showed the (unchanged) policy as "known after apply".

## What main creates
| Resource | Notes |
|---|---|
| `floods-site-<account_id>` bucket | private, BPA all, SSE-S3, BucketOwnerEnforced, versioning off, abort multipart uploads after 7 days, `prevent_destroy`. Prefixes `site/` (React build) and `data/` (exports). |
| Bucket policy | CloudFront (`AWS:SourceArn` = this distribution) may `GetObject` and `ListBucket` (ListBucket makes missing keys a real **404**, not 403); deny non-TLS. |
| OAC | s3, sigv4, always. Origins `site` (origin path `/site`) and `data` (no path). |
| Cache policy `floods-honor-origin` | min 0 / default 60 / max 31536000, gzip + brotli, nothing in the key. Objects carry their own Cache-Control (hashed assets 1 y immutable; `index.html`, `data/manifest.json` 60 s; `data/<run_id>/*` immutable). |
| Function `floods-spa-rewrite` | viewer-request, **default behavior only**: extension-less paths → `/index.html`; `/data/*` is untouched. |
| Response headers `floods-security-headers` | HSTS 1 y + includeSubDomains (no preload), nosniff, frame DENY, strict-origin-when-cross-origin, CSP `default-src 'self'; …` (tune in M3). |
| Distribution | redirect-to-https, http2and3, IPv6, PriceClass_100, root `index.html`, no logging, `/data/*` → data origin. |
| ACM certificate (us-east-1) | `floods.alexkholland.dev`, DNS validation. |
| IAM user `/svc/dw-etl-exporter` | no console, **no access key in Terraform**; policy: Put/Delete on `data/*`, ListBucket with `s3:prefix` like `data/*`. |
| IAM role `claude-readonly` | trusted only for `aws:PrincipalArn` = the admin role (`role/managed/AccountFullAccessRole`); `ReadOnlyAccess` + deny `GetObject` on state objects; 1 h sessions. |

Checkov (3.4.12): 0 failed (98 passed); 18 deliberate skips, each justified inline (`#checkov:skip=…`)
— WAF, access logs, replication, KMS, versioning (site), event notifications, origin failover,
geo restriction, HSTS preload, default-cert TLS floor (only before the custom domain), IAM user
(no OIDC under the SCP), policy on a user (no IAM groups under the SCP).

## Verification (2026-12-01)
| Check | Result |
|---|---|
| `https://floods.alexkholland.dev/` and `https://<dist>.cloudfront.net/` | 200, `text/html`, `cache-control: max-age=60`, HSTS / nosniff / frame DENY / referrer / CSP |
| `/some/route` | 200, serves `index.html` (CloudFront Function) |
| `/data/missing.json`, `/missing.js` | 404 (not rewritten; real 404 via `s3:ListBucket`) |
| `http://…` | 301 → https |
| direct S3 object URL | 403 |
| TLS on the custom domain | ACM cert (Amazon RSA 2048), TLS 1.2 accepted, TLS 1.1 refused |
| `dw-etl-exporter` (policy simulator, with `aws:RequestedRegion`) | Put/Delete `data/*` and List `data/` allowed; `site/` writes, any GetObject, CloudFront actions denied |
| `alex-ro` | reads allowed; `GetObject` on state objects explicitly denied |
| `plan -var enable_custom_domain=true` after apply | no changes |
| plain `plan` after flipping the default to `true` | no changes |

`iam simulate-principal-policy` must be given `--context-entries ContextKeyName=aws:RequestedRegion,ContextKeyValues=us-east-2,ContextKeyType=string`;
without it the Region SCP makes every regional action look like an `explicitDeny`.

Placeholder upload (M1 only; the real upload comes with M3):
`aws s3 cp index.html s3://floods-site-<id>/site/index.html --profile alex --content-type "text/html; charset=utf-8" --cache-control "max-age=60"`.

## Rollback
- **Custom domain:** plan with `-var enable_custom_domain=false` (removes alias + viewer cert, keeps the
  certificate); remove the `floods` CNAME in Cloudflare.
- **Content:** the site is static; re-upload the previous build (`site/`) and invalidate `/*`.
- **Infrastructure:** both buckets have `prevent_destroy`; removing them is a deliberate two-step
  change (drop the lifecycle guard in a reviewed commit, empty the bucket, then destroy). Never
  destroy the state bucket while any configuration still uses it.
- **Exporter key:** if one is ever created out of band, delete or deactivate it in IAM; Terraform
  does not manage keys.
