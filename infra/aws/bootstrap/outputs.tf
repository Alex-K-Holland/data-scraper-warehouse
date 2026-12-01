output "state_bucket" {
  description = "Terraform state bucket (pass as -backend-config=\"bucket=...\" to init)."
  value       = aws_s3_bucket.state.bucket
}
