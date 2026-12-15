#!/usr/bin/env bash
# Usage: switch.sh <version>. Points funnelfox-billing/<major>/ to funnelfox-billing/<version>/.
# Nothing is written to <major>/ until every file of the release is found on the CDN.
set -euo pipefail
. "$(dirname "$0")/lib.sh"

VERSION="${1#v}"
MAJOR="${VERSION%%.*}"
SRC="funnelfox-billing/${VERSION}"
DST="funnelfox-billing/${MAJOR}"
: "${R2_BUCKET:?}" "${R2_ENDPOINT:?}"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

if ! s3 s3 cp "s3://${R2_BUCKET}/${SRC}/meta.json" "${WORK}/meta.json" --only-show-errors >/dev/null 2>&1; then
  echo "${SRC}/meta.json is not on the CDN: the version was not uploaded, or its upload did not finish. Versions on the CDN:"
  s3 s3 ls "s3://${R2_BUCKET}/funnelfox-billing/" \
    | awk '{print $2}' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+/$' | tr -d '/' | sort -V || true
  exit 1
fi

if ! KIND=$(jq -r --arg version "$VERSION" --arg pattern "$RELEASE_PATH_PATTERN" '
  if type != "object" or .version != $version then "wrong"
  elif has("files") | not then "legacy"
  elif (.files | type) == "array" and all(.files[]; type == "string" and test($pattern) and (split("/") | index("..") | not) and . != "meta.json") then "listed"
  else "wrong" end' "${WORK}/meta.json" 2>/dev/null); then
  KIND=wrong
fi

case "$KIND" in
  listed | legacy) ;;
  *)
    echo "${SRC}/meta.json is not the meta.json of ${VERSION} with a valid file list, ${DST}/ is left as it was"
    exit 1
    ;;
esac

if [ "$KIND" = listed ]; then
  FILES=$(jq -r '.files[]' "${WORK}/meta.json")
else
  # Released before meta.json listed its files: index.js and its chunks, no Primer Checkout.
  echo "${VERSION} predates the file list in meta.json, switching index.js and its chunks"
  if ! LISTING=$(s3 s3 ls "s3://${R2_BUCKET}/${SRC}/"); then
    echo "Could not list ${SRC}/ to find its chunks, ${DST}/ is left as it was"
    exit 1
  fi
  FILES=$(awk '{print $4}' <<< "$LISTING" | grep -E '^chunk-.*\.js$' || true)
  FILES=$(printf '%s\nindex.js' "$FILES" | sed '/^$/d')
fi

if ! grep -qx index.js <<< "$FILES"; then
  echo "${SRC}/meta.json does not list index.js"
  exit 1
fi

MISSING=""
while read -r file; do
  if ! s3 s3api head-object --bucket "$R2_BUCKET" --key "${SRC}/${file}" >/dev/null 2>&1; then
    MISSING="${MISSING}  ${SRC}/${file}"$'\n'
  fi
done <<< "$FILES"
if [ -n "$MISSING" ]; then
  echo "${VERSION} is incomplete on the CDN, ${DST}/ is left as it was. Missing:"
  printf '%s' "$MISSING"
  exit 1
fi

copy() {
  local file="$1"
  if is_immutable "$file"; then
    s3 s3 cp "s3://${R2_BUCKET}/${SRC}/${file}" "s3://${R2_BUCKET}/${DST}/${file}" --only-show-errors
  else
    s3 s3 cp "s3://${R2_BUCKET}/${SRC}/${file}" "s3://${R2_BUCKET}/${DST}/${file}" \
      --metadata-directive REPLACE --cache-control "$SHORT_CACHE" \
      --content-type "$(content_type "$file")" --only-show-errors
  fi
}

while read -r file; do
  copy "$file"
done <<< "$(in_upload_order "$FILES")"
copy meta.json
