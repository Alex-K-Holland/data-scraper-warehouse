data "aws_caller_identity" "current" {}

locals {
  account_id   = data.aws_caller_identity.current.account_id
  site_bucket  = "floods-site-${local.account_id}"
  state_bucket = "floods-tfstate-${local.account_id}" # created by ../bootstrap
}

# Private bucket behind CloudFront. Prefixes: site/ (React build, origin "site") and data/
# (exports, origin "data"). Versioning off: both prefixes are rebuilt from the repo / warehouse.
resource "aws_s3_bucket" "site" {
  #checkov:skip=CKV_AWS_18:No server access logs by decision (site traffic goes through CloudFront; logging is out of scope for M1)
  #checkov:skip=CKV_AWS_21:Versioning off by decision: site/ is rebuilt from git, data/ from the warehouse
  #checkov:skip=CKV_AWS_144:No cross-region replication: content is reproducible; replication doubles cost
  #checkov:skip=CKV_AWS_145:SSE-S3 by decision; SSE-KMS would also need a KMS key policy for the CloudFront OAC principal and adds per-request cost
  #checkov:skip=CKV2_AWS_62:No event notifications: nothing consumes them
  bucket = local.site_bucket

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "site" {
  bucket = aws_s3_bucket.site.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256" # SSE-S3
    }
  }
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket                  = aws_s3_bucket.site.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    id     = "abort-incomplete-multipart-uploads"
    status = "Enabled"
    filter {}

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

resource "aws_s3_bucket_ownership_controls" "site" {
  bucket = aws_s3_bucket.site.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

data "aws_iam_policy_document" "site" {
  statement {
    sid       = "CloudFrontReadObjects"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.site.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.site.arn]
    }
  }

  # Lets S3 answer 404 (not 403) for missing keys, so /data/missing.json is a real 404. Listing
  # is not reachable through the distribution: no query strings are forwarded and the bucket
  # root is never an origin path (site -> /site/..., data -> /data/...).
  statement {
    sid       = "CloudFrontListForReal404"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.site.arn]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.site.arn]
    }
  }

  statement {
    sid       = "DenyNonTLS"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.site.arn, "${aws_s3_bucket.site.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = data.aws_iam_policy_document.site.json

  depends_on = [aws_s3_bucket_public_access_block.site]
}
