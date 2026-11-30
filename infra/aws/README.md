# infra/aws — website infrastructure (Terraform)

**Status: stub (Phase 3 M0).** Nothing is defined or deployed yet; resources arrive in M1.

Planned: a private S3 bucket for the static site and data export, a CloudFront distribution with
origin access control in front of it, an ACM certificate (must be in **us-east-1** for CloudFront),
and DNS for the site hostname. Plan and design notes: [`docs/website.md`](../../docs/website.md).

Conventions (see also the AWS section of `CLAUDE.md`):
- Provider auth comes from the AWS CLI profile (`aws login` session); no access keys in files.
  Tested 2026-11-30: Terraform 1.17.2 + hashicorp/aws 6.74.0 read the `aws login` profile
  directly (`data "aws_caller_identity"`).
- Default Region is the project home Region; ACM for CloudFront lives in us-east-1 (aliased provider).
- No state, `.tfvars` or plan files in git (`.gitignore`); `*.tfvars.example` documents variables.
