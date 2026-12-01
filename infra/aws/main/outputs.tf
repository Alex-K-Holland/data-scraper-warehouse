output "site_bucket" {
  value = aws_s3_bucket.site.bucket
}

output "distribution_id" {
  value = aws_cloudfront_distribution.site.id
}

output "distribution_domain_name" {
  description = "Point the Cloudflare CNAME (DNS only) for the custom domain here."
  value       = aws_cloudfront_distribution.site.domain_name
}

output "certificate_arn" {
  value = aws_acm_certificate.site.arn
}

output "certificate_status" {
  value = aws_acm_certificate.site.status
}

output "certificate_validation_records" {
  description = "Add in Cloudflare as CNAME, DNS only (grey cloud)."
  value = [for o in aws_acm_certificate.site.domain_validation_options : {
    name  = o.resource_record_name
    type  = o.resource_record_type
    value = o.resource_record_value
  }]
}

output "exporter_user_arn" {
  value = aws_iam_user.exporter.arn
}

output "readonly_role_arn" {
  value = aws_iam_role.readonly.arn
}
