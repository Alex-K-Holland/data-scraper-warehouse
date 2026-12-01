# Certificate for the custom domain, in us-east-1 (CloudFront requirement). DNS lives in
# Cloudflare: Terraform outputs the validation CNAME and someone adds it there (DNS only).
resource "aws_acm_certificate" "site" {
  provider          = aws.us_east_1
  domain_name       = var.domain_name
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# Phase 2 only (enable_custom_domain = true): waits until ACM has validated the certificate.
resource "aws_acm_certificate_validation" "site" {
  count    = var.enable_custom_domain ? 1 : 0
  provider = aws.us_east_1

  certificate_arn         = aws_acm_certificate.site.arn
  validation_record_fqdns = [for o in aws_acm_certificate.site.domain_validation_options : o.resource_record_name]
}
