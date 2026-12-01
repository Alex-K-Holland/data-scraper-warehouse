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

# Built with jsonencode, not an aws_iam_policy_document data source: a data source that reads the
# distribution is deferred to apply time whenever the distribution has pending changes, which made
# every distribution update also show this policy as "(known after apply)".
locals {
  cloudfront_source_arn = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.site.arn } }

  site_bucket_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "CloudFrontReadObjects"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.site.arn}/*"
        Condition = local.cloudfront_source_arn
      },
      {
        # Lets S3 answer 404 (not 403) for missing keys, so /data/missing.json is a real 404.
        # Listing is not reachable through the distribution: no query strings are forwarded and
        # the bucket root is never an origin path (site -> /site/..., data -> /data/...).
        Sid       = "CloudFrontListForReal404"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:ListBucket"
        Resource  = aws_s3_bucket.site.arn
        Condition = local.cloudfront_source_arn
      },
      {
        Sid       = "DenyNonTLS"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = ["${aws_s3_bucket.site.arn}/*", aws_s3_bucket.site.arn]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
    ]
  })
}

resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = local.site_bucket_policy

  depends_on = [aws_s3_bucket_public_access_block.site]
}
