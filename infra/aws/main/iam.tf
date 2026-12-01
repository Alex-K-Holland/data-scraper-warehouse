# --- Exporter (M2): writes the data/ prefix only. No console access and no access key here:
# a key, if needed, is created out of band and stored on the ETL host, never in Terraform state.
resource "aws_iam_user" "exporter" {
  #checkov:skip=CKV_AWS_273:The exporter runs on the homelab ETL host, outside AWS; the SCP denies iam:*Provider* (no OIDC/federation), so a scoped IAM user without console access is the option
  name = "dw-etl-exporter"
  path = "/svc/"
}

data "aws_iam_policy_document" "exporter" {
  statement {
    sid       = "WriteDataPrefix"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.site.arn}/data/*"]
  }

  statement {
    sid       = "ListDataPrefix"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.site.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["data/*"]
    }
  }
}

resource "aws_iam_policy" "exporter" {
  name        = "floods-exporter-data-prefix"
  path        = "/svc/"
  description = "dw-etl-exporter: put/delete/list under s3://floods-site-*/data/ only"
  policy      = data.aws_iam_policy_document.exporter.json
}

resource "aws_iam_user_policy_attachment" "exporter" {
  #checkov:skip=CKV_AWS_40:The SCP denies IAM groups; the managed policy is attached to the single service user
  user       = aws_iam_user.exporter.name
  policy_arn = aws_iam_policy.exporter.arn
}

# --- Read-only role for routine inspection (profile alex-ro, chained from the alex session).
data "aws_iam_role" "admin" {
  name = var.admin_role_name
}

data "aws_iam_policy_document" "readonly_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${local.account_id}:root"]
    }
    # aws:PrincipalArn of an assumed-role session is the ROLE ARN (with path), e.g.
    # arn:aws:iam::<id>:role/managed/AccountFullAccessRole, not the session ARN.
    condition {
      test     = "ArnEquals"
      variable = "aws:PrincipalArn"
      values   = [data.aws_iam_role.admin.arn]
    }
  }
}

resource "aws_iam_role" "readonly" {
  name                 = "claude-readonly"
  description          = "Routine read-only inspection (profile alex-ro); assumed from the admin session"
  assume_role_policy   = data.aws_iam_policy_document.readonly_trust.json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "readonly" {
  role       = aws_iam_role.readonly.name
  policy_arn = "arn:aws:iam::aws:policy/ReadOnlyAccess"
}

# State files can contain sensitive values: reading them takes the admin profile.
data "aws_iam_policy_document" "readonly_deny_state" {
  statement {
    sid       = "DenyReadTerraformState"
    effect    = "Deny"
    actions   = ["s3:GetObject", "s3:GetObjectVersion"]
    resources = ["arn:aws:s3:::${local.state_bucket}/*"]
  }
}

resource "aws_iam_role_policy" "readonly_deny_state" {
  name   = "deny-terraform-state-read"
  role   = aws_iam_role.readonly.id
  policy = data.aws_iam_policy_document.readonly_deny_state.json
}
