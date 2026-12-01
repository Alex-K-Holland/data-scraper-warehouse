#!/usr/bin/env bash
# Deploy the web build to s3://floods-site-<account_id>/site/ (served by CloudFront).
#
#   web/scripts/deploy.sh --dry-run        # build + show what would be uploaded, upload nothing
#   web/scripts/deploy.sh                  # build, test, upload
#   options: --profile NAME (default alex), --bucket NAME (default floods-site-<account>),
#            --skip-build (deploy the existing dist/)
#
# Upload order (so a visitor never gets an index.html whose assets are missing):
#   1. dist/assets/*   hashed file names -> Cache-Control: public, max-age=31536000, immutable
#   2. other files     (favicon.svg, ...) -> public, max-age=3600
#   3. index.html      last               -> public, max-age=60
# Old hashed assets are NOT deleted, so pages already open keep working and a rollback only
# needs the previous index.html. Never touches data/ (every destination is under site/).
#
# Rollback: the previous index.html is saved to web/.deploy-history/<UTC>-<git sha>/ before
# each upload; re-upload it:
#   aws s3 cp web/.deploy-history/<release>/index.html s3://<bucket>/site/index.html \
#     --profile alex --content-type "text/html; charset=utf-8" --cache-control "public, max-age=60"
# Viewers get it within 60 s (no CloudFront invalidation needed).
set -euo pipefail

PROFILE=alex
BUCKET=""
DRY=0
BUILD=1
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --skip-build) BUILD=0 ;;
    --profile) PROFILE="$2"; shift ;;
    --bucket) BUCKET="$2"; shift ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "deploy: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

WEB="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WEB"

if [ -z "$BUCKET" ]; then
  ACCOUNT="$(aws sts get-caller-identity --profile "$PROFILE" --query Account --output text)"
  BUCKET="floods-site-${ACCOUNT}"
fi
case "$BUCKET" in
  ""|*/*|*" "*) echo "deploy: invalid bucket name '$BUCKET'" >&2; exit 1 ;;
esac
DEST="s3://${BUCKET}/site"   # every upload below is under this prefix; never data/

if [ -n "$(git status --porcelain -- . 2>/dev/null)" ]; then
  echo "deploy: warning: web/ has uncommitted changes" >&2
fi
SHA="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"

if [ "$BUILD" -eq 1 ]; then
  npm run lint
  npm test
  npm run build
fi
[ -f dist/index.html ] || { echo "deploy: dist/index.html missing (build first)" >&2; exit 1; }

DRYFLAG=()
[ "$DRY" -eq 1 ] && DRYFLAG=(--dryrun)
S3=(aws s3 --profile "$PROFILE" --only-show-errors)
[ "$DRY" -eq 1 ] && S3=(aws s3 --profile "$PROFILE")

echo "deploy: $SHA -> $DEST (profile $PROFILE)$([ "$DRY" -eq 1 ] && echo ', DRY RUN')"

# 0. Keep the live index.html for rollback.
if [ "$DRY" -eq 0 ]; then
  HIST=".deploy-history/$(date -u +%Y%m%dT%H%M%SZ)-${SHA}"
  mkdir -p "$HIST"
  if aws s3 cp "$DEST/index.html" "$HIST/previous-index.html" --profile "$PROFILE" --only-show-errors; then
    echo "deploy: previous index.html saved to web/$HIST/previous-index.html"
  else
    echo "deploy: no previous index.html (first deploy?)"
  fi
  cp dist/index.html "$HIST/index.html"
fi

# 1. Hashed assets, immutable.
if [ -d dist/assets ]; then
  "${S3[@]}" sync dist/assets "$DEST/assets" "${DRYFLAG[@]}" \
    --cache-control "public, max-age=31536000, immutable"
fi

# 2. Everything else except index.html and assets/ (not hashed: short cache).
"${S3[@]}" sync dist "$DEST" "${DRYFLAG[@]}" \
  --exclude "index.html" --exclude "assets/*" \
  --cache-control "public, max-age=3600"

# 3. index.html last.
"${S3[@]}" cp dist/index.html "$DEST/index.html" "${DRYFLAG[@]}" \
  --content-type "text/html; charset=utf-8" --cache-control "public, max-age=60"

echo "deploy: done$([ "$DRY" -eq 1 ] && echo ' (dry run: nothing uploaded)')."
[ "$DRY" -eq 0 ] && echo "deploy: check https://floods.alexkholland.dev/ (live within 60 s)."
exit 0
