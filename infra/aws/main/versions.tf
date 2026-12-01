terraform {
  required_version = "~> 1.17"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.74"
    }
  }

  # Partial configuration: the bucket name contains the account ID, which stays out of the repo.
  #   terraform init -backend-config="bucket=floods-tfstate-<account_id>"
  backend "s3" {
    key          = "main/terraform.tfstate"
    region       = "us-east-2"
    use_lockfile = true
    profile      = "alex"
    encrypt      = true
  }
}

locals {
  default_tags = {
    project    = "floods"
    managed_by = "terraform"
    repo       = "data-scraper-warehouse"
  }
}

provider "aws" {
  region  = "us-east-2"
  profile = "alex"

  default_tags {
    tags = local.default_tags
  }
}

# ACM certificates for CloudFront must live in us-east-1. Used ONLY for the certificate.
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = "alex"

  default_tags {
    tags = local.default_tags
  }
}
