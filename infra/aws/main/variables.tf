variable "domain_name" {
  description = "Public hostname of the site (DNS is managed in Cloudflare, outside Terraform)."
  type        = string
  default     = "floods.alexkholland.dev"
}

variable "enable_custom_domain" {
  description = <<-EOT
    Two-phase custom domain. false: distribution on *.cloudfront.net, certificate requested (add the
    validation CNAME in Cloudflare). true: wait for validation, attach alias + certificate.
    Default true since the domain went live (2026-12-01); pass false only to roll it back.
  EOT
  type        = bool
  default     = true
}

variable "admin_role_name" {
  description = "IAM role behind the `aws login` admin session (profile alex); trusted by claude-readonly."
  type        = string
  default     = "AccountFullAccessRole"
}
