#!/usr/bin/env bash
# Usage: upload.sh <version> <key> <cache-control>. Uploads dist-cdn/ (or $DIST) to funnelfox-billing/<key>/.
# meta.json lists every file of the release, so the switch can check a release is complete before using it.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

VERSION="$1"
KEY="$2"
CACHE_CONTROL="$3"
DIST="${DIST:-dist-cdn}"
: "${R2_BUCKET:?}" "${R2_ENDPOINT:?}"

FILES=$(cd "$DIST" && find . -type f ! -name meta.json | sed 's|^\./||' | LC_ALL=C sort)
if ! grep -qx index.js <<< "$FILES"; then
  echo "${DIST}/index.js is missing"
  exit 1
fi
while read -r file; do
  if ! is_release_path "$file"; then
    echo "${DIST}/${file}: the switch only accepts file names of letters, digits, '.', '_' and '-'"
    exit 1
  fi
done <<< "$FILES"

jq -n \
  --arg version "$VERSION" \
  --arg gitSha "${GITHUB_SHA:-}" \
  --arg builtAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg files "$FILES" \
  '{version: $version, gitSha: $gitSha, builtAt: $builtAt, files: ($files | split("\n"))}' > "${DIST}/meta.json"

upload() {
  local file="$1" cache="$CACHE_CONTROL"
  if is_immutable "$file"; then cache="$IMMUTABLE_CACHE"; fi
  s3 s3 cp "${DIST}/${file}" "s3://${R2_BUCKET}/funnelfox-billing/${KEY}/${file}" \
    --cache-control "$cache" --content-type "$(content_type "$file")" --only-show-errors
}

while read -r file; do
  upload "$file"
done <<< "$(in_upload_order "$FILES")"
upload meta.json
