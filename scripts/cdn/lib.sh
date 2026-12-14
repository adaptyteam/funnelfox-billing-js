SHORT_CACHE="public, max-age=60, s-maxage=60, must-revalidate"
IMMUTABLE_CACHE="public, max-age=31536000, immutable"

s3() {
  aws "$@" --endpoint-url "$R2_ENDPOINT"
}

content_type() {
  case "$1" in
    *.js) echo "application/javascript; charset=utf-8" ;;
    *.json) echo "application/json; charset=utf-8" ;;
    *.md) echo "text/markdown; charset=utf-8" ;;
    *) echo "application/octet-stream" ;;
  esac
}

is_immutable() {
  case "$1" in
    chunk-*.js | primer-js/chunks/*) return 0 ;;
    *) return 1 ;;
  esac
}

# Chunks first, then the other files, index.js last: a client that gets the new index.js finds everything it loads.
in_upload_order() {
  local files="$1" file
  while read -r file; do
    if is_immutable "$file"; then echo "$file"; fi
  done <<< "$files"
  while read -r file; do
    if ! is_immutable "$file" && [ "$file" != index.js ]; then echo "$file"; fi
  done <<< "$files"
  echo index.js
}
