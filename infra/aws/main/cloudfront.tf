resource "aws_cloudfront_origin_access_control" "site" {
  name                              = "floods-site"
  description                       = "CloudFront -> private floods site bucket"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Honors the objects' Cache-Control (set on upload: hashed assets max-age=31536000,immutable;
# index.html and data/manifest.json max-age=60; data/<run_id>/* immutable). Objects without
# Cache-Control get 60 s (managed CachingOptimized would give them 1 day).
resource "aws_cloudfront_cache_policy" "honor_origin" {
  name        = "floods-honor-origin"
  comment     = "Honor object Cache-Control; default 60 s"
  min_ttl     = 0
  default_ttl = 60
  max_ttl     = 31536000

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_gzip   = true
    enable_accept_encoding_brotli = true
    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "none"
    }
    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

resource "aws_cloudfront_response_headers_policy" "security" {
  #checkov:skip=CKV_AWS_259:HSTS is 1 year + includeSubDomains as specified; "preload" is deliberately off (it commits the whole alexkholland.dev zone to browser preload lists)
  name    = "floods-security-headers"
  comment = "HSTS, nosniff, frame DENY, referrer, CSP (tuned in M3 if the app needs more)"

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      override                   = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
    content_security_policy {
      content_security_policy = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'none'"
      override                = true
    }
  }
}

resource "aws_cloudfront_function" "spa_rewrite" {
  name    = "floods-spa-rewrite"
  runtime = "cloudfront-js-2.0"
  comment = "SPA routing: extension-less paths -> /index.html (default behavior only)"
  publish = true
  code    = file("${path.module}/functions/spa_rewrite.js")
}

resource "aws_cloudfront_distribution" "site" {
  #checkov:skip=CKV_AWS_68:No WAF: a static, read-only site; a web ACL costs ~$5+/month against a $20 limit
  #checkov:skip=CKV2_AWS_47:No WAF (see CKV_AWS_68), so no WAF managed rules
  #checkov:skip=CKV_AWS_86:No access logging by decision (M1 spec)
  #checkov:skip=CKV_AWS_310:No origin failover: single private S3 origin for a static site
  #checkov:skip=CKV_AWS_374:No geo restriction: the site is public
  #checkov:skip=CKV_AWS_174:Only while enable_custom_domain = false: *.cloudfront.net uses the default certificate, whose minimum TLS version cannot be set; with the custom domain the policy is TLSv1.2_2021
  enabled             = true
  comment             = "floods website"
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  price_class         = "PriceClass_100"
  default_root_object = "index.html"
  aliases             = var.enable_custom_domain ? [var.domain_name] : []

  origin {
    origin_id                = "site"
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_path              = "/site"
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  origin {
    origin_id                = "data"
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  default_cache_behavior {
    target_origin_id           = "site"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.honor_origin.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.spa_rewrite.arn
    }
  }

  ordered_cache_behavior {
    path_pattern               = "/data/*"
    target_origin_id           = "data"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.honor_origin.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = var.enable_custom_domain ? null : true
    acm_certificate_arn            = var.enable_custom_domain ? aws_acm_certificate_validation.site[0].certificate_arn : null
    ssl_support_method             = var.enable_custom_domain ? "sni-only" : null
    minimum_protocol_version       = var.enable_custom_domain ? "TLSv1.2_2021" : null
  }
}
