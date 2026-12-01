terraform {
  required_version = "~> 1.17"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.74"
    }
  }
}

provider "aws" {
  region  = "us-east-2"
  profile = "alex"

  default_tags {
    tags = {
      project    = "floods"
      managed_by = "terraform"
      repo       = "data-scraper-warehouse"
    }
  }
}
