---
title: "AWS Account"
snapshot: 2026-12-02
source: Obsidian vault, dev-brain/02-Projects/data-scraper-warehouse/AWS Account.md
---

# AWS Account

The project account that hosts the Phase 3 website. Hub: [Phase 3 - Website](phase-3-website.md). Back to [tasks](tasks.md).

**No secrets here.** The account ID is an identifier, not a credential.

| | |
|---|---|
| Account ID | `<account_id>` (kept out of the repo) |
| Caller identity | assumed role `AccountFullAccessRole` (an `aws login` session) |
| CLI profile | `alex`: `aws login` session (`login_session` in `~/.aws/config`), no access keys; default Region us-east-2 |
| Home Region | **us-east-2**. ACM certificates for CloudFront must be in **us-east-1**. |
| Spend limit | **$20**, with alerts at 50 / 75 / 90%. **Verified by the owner in AWS Settings, 2026-11-30.** |

**Spend-limit note:** the limit is the new experience's own spend-limit feature, configured in AWS Settings. It isn't an AWS Budgets budget, so `aws budgets describe-budgets` shows nothing. Check it in the console, not with the CLI.

## Rules
- **Never activate "advanced features"** (AWS Organizations).
- Use `--profile alex` everywhere. AWS commands are read-only unless the task explicitly allows writes. See the AWS section of `CLAUDE.md` in the repo.
- Never print, log or store access keys, session tokens or `export-credentials` output.
- On AccessDenied or an SCP denial: **stop and report**. Don't work around it.

## Service credentials
| identity | credential | created | rotate by | where |
|---|---|---|---|---|
| IAM user `svc/dw-etl-exporter` | 1 access key (Active) | **2026-12-02 01:24 UTC** (2026-12-01 local) | **2027-03-02** (90 days) | `/etc/dw-etl.env` on CT 220 (root:etl 0640) only; never in git or the vault |

**Rotation:**
1. Create a second key with profile `alex`, writing it straight into `/etc/dw-etl.env` the same way.
2. Run `dw-etl export --dry-run`.
3. Deactivate the old key, then delete it.

At most 2 keys per user.

## Monitoring (not AWS)
| what | where | notes |
|---|---|---|
| healthchecks.io check for the nightly `dw-etl-daily` (dead-man's switch, [Phase 3 - Website](phase-3-website.md) PR #10) | ping URL in `/etc/dw-etl.env` on CT 220 (`HC_PING_URL`, root:etl 0640) only; never in git or the vault | set up 2026-12-02; cron `30 3 * * *` UTC, 1 h grace. The URL works like a credential: anyone who has it can ping the check. To rotate, regenerate the ping URL in the dashboard, then replace the line in place |

## Project SCP constraints
- **Regions** limited to **us-east-2, us-east-1, us-west-2**.
- **No IAM console users, groups, or account aliases.**
- **No `iam:*Provider*`**, so no OIDC identity provider and no GitHub Actions OIDC deploy role. Deploys run from the workstation with the `alex` profile; how CI deploys is still an open question for M5.

## Tooling (workstation)
| tool | version | where | verification |
|---|---|---|---|
| Terraform | 1.17.2 | `~/.local/bin/terraform` | SHA256SUMS signature checked with HashiCorp's release key (`C874 011F 0AB4 0511 0D02 1055 3436 5D94 72D7 468F`, "Good signature"), and the zip's SHA256 matches |
| gitleaks | 8.30.1 | `~/.local/bin/gitleaks` | SHA256 matches the release `checksums.txt` (no signature is published) |
| AWS CLI | 2.38.0 | `/usr/bin/aws` | system package |

All three were installed or confirmed 2026-11-30 and are on PATH in login shells. To upgrade, re-download, verify, and `install -m 0755` into `~/.local/bin`.

**Terraform ↔ `aws login`:** the hashicorp/aws provider 6.74.0 reads the `alex` profile directly.
- **Test:** `data "aws_caller_identity"` only, `plan`, no state kept. It resolved `<account_id>`.
- **Not needed:** a `credential_process` fallback.
