# Bootstrap state lives in the bucket it creates (migrated after the first, local-state apply):
#   terraform init -migrate-state -backend-config="bucket=floods-tfstate-<account_id>"
terraform {
  backend "s3" {
    key          = "bootstrap/terraform.tfstate"
    region       = "us-east-2"
    use_lockfile = true
    profile      = "alex"
    encrypt      = true
  }
}
