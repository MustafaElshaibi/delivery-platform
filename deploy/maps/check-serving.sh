#!/usr/bin/env bash
# Checks how the reverse proxy serves map tiles, with the real Caddyfile and compose.yaml: only the
# proxy and a stand-in for the storage are started (project wassel-maps-check, removed after).
# Ports: HTTPS_PORT and HTTP_PORT (default 18443, 18080). Needs Docker and curl.
# shellcheck disable=SC2329 # the helpers are called through check() and trap
set -euo pipefail

deploy=$(cd "$(dirname "$0")/.." && pwd)
https=${HTTPS_PORT:-18443}
http=${HTTP_PORT:-18080}
tmp=$(mktemp -d)
failed=0

mkdir -p "$tmp/deploy/env" "$tmp/tiles/v1/15/1" "$tmp/tiles/v1/fonts/Noto Sans Regular" "$tmp/tiles/.build-x/15/1"
cp "$deploy/compose.yaml" "$deploy/Caddyfile" "$tmp/deploy/"
for service in api admin-web merchant-web migrate; do : >"$tmp/deploy/env/$service.env"; done
printf 'not really a png' >"$tmp/tiles/v1/15/1/2.png"
cp "$tmp/tiles/v1/15/1/2.png" "$tmp/tiles/.build-x/15/1/2.png"
echo '{}' >"$tmp/tiles/v1/build.json"
echo '{"version":8}' >"$tmp/tiles/v1/streets-light-ar.json"
printf 'PMTiles-0123456789' >"$tmp/tiles/v1/city.pmtiles"
printf 'glyphs' >"$tmp/tiles/v1/fonts/Noto Sans Regular/0-255.pbf"
cat >"$tmp/deploy/.env" <<END
COMPOSE_PROJECT_NAME=wassel-maps-check
API_DOMAIN=api.localhost
ADMIN_DOMAIN=admin.localhost
MERCHANT_DOMAIN=merchant.localhost
FILES_DOMAIN=files.localhost
TLS=internal
HTTP_PORT=$http
HTTPS_PORT=$https
STORAGE_UPSTREAM=storage-stub:8333
EDGE_SUBNET=172.31.239.0/24
API_IMAGE=unused
ADMIN_WEB_IMAGE=unused
MERCHANT_WEB_IMAGE=unused
MIGRATE_IMAGE=unused
MAP_TILES_DIR=$tmp/tiles
END
cat >"$tmp/deploy/stub.yaml" <<'END'
services:
  storage-stub:
    image: caddy:2.11.9-alpine
    command: ['caddy', 'respond', '--listen', ':8333', '--body', 'from storage']
    networks: [backend]
END
compose() {
  docker compose --project-directory "$tmp/deploy" -f "$tmp/deploy/compose.yaml" \
    -f "$tmp/deploy/stub.yaml" "$@"
}
cleanup() {
  compose down -v >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

compose config --quiet
compose up -d --no-deps storage-stub proxy >/dev/null 2>&1
compose exec -T proxy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1
echo 'ok    compose config, caddy validate'

request() { # path [curl options]; leaves the headers and body in $tmp, prints the status
  local path=$1
  shift
  curl -sk --path-as-is --resolve "files.localhost:$https:127.0.0.1" -D "$tmp/headers" \
    -o "$tmp/body" -w '%{http_code}' "$@" "https://files.localhost:$https$path"
}
check() { # description, condition...
  local what=$1
  shift
  if "$@"; then echo "ok    $what"; else
    echo "FAIL  $what"
    failed=1
  fi
}
header() { grep -qi "^$1" "$tmp/headers"; }
body() { grep -q "$1" "$tmp/body"; }
no() { ! "$@"; }

for _ in $(seq 30); do
  [ "$(request /ready || true)" = 200 ] && break
  sleep 1
done

check 'a tile is served' test "$(request /map-tiles/v1/15/1/2.png)" = 200
check '  as image/png' header 'content-type: image/png'
check '  cached for a year' header 'cache-control: public, max-age=31536000, immutable'
check '  with the security headers' header 'strict-transport-security:'
check '  and nosniff' header 'x-content-type-options: nosniff'
check 'HEAD works' test "$(request /map-tiles/v1/15/1/2.png -I)" = 200
for method in POST PUT DELETE OPTIONS; do
  check "$method is refused" test "$(request /map-tiles/v1/15/1/2.png -X $method)" = 405
done
check 'a missing tile is 404' test "$(request /map-tiles/v1/15/1/3.png)" = 404
check '  not from the storage' no body 'from storage'
check '  and not cached for good' no header 'cache-control:.*immutable'
# The vector map: a byte range of one file, read from another origin.
check 'a range of the vector map' test \
  "$(request /map-tiles/v1/city.pmtiles -H 'Range: bytes=0-6' -H 'Origin: https://admin.localhost')" = 206
check '  is only that range' test "$(cat "$tmp/body")" = PMTiles
check '  readable by the consoles' header 'access-control-allow-origin: \*'
check '  cached for a year' header 'cache-control: public, max-age=31536000, immutable'
check 'a browser may ask to read a range' test \
  "$(request /map-tiles/v1/city.pmtiles -X OPTIONS -H 'Access-Control-Request-Headers: range')" = 204
check '  and is told it can' header 'access-control-allow-headers: range'
check 'a style is served' test "$(request /map-tiles/v1/streets-light-ar.json)" = 200
check '  as JSON' header 'content-type: application/json'
check 'a font range is served' test \
  "$(request '/map-tiles/v1/fonts/Noto%20Sans%20Regular/0-255.pbf')" = 200
check 'a missing font range is 404' test \
  "$(request '/map-tiles/v1/fonts/Noto%20Sans%20Regular/256-511.pbf')" = 404
for path in /map-tiles/ /map-tiles/v1/ /map-tiles/v1/fonts/ /map-tiles/v1/other.json /map-tiles/v1/15/1 /map-tiles/v1/build.json \
  /map-tiles/.build-x/15/1/2.png /map-tiles/v1/../../../etc/passwd \
  '/map-tiles/v1/%2e%2e/%2e%2e/etc/passwd' '/map-tiles/v1/15/1/..%2f..%2f..%2f..%2fetc%2fpasswd'; do
  status=$(request "$path")
  # A path that climbs out of /map-tiles/ is an ordinary storage request, as before.
  check "no file or listing at $path ($status)" no body 'root:\|not really\|href=\|{}'
done
check 'a storage path is still proxied' test "$(request /public-bucket/photo.jpg)" = 200
check '  by the storage' body 'from storage'
check '  without the tile cache header' no header 'cache-control:.*immutable'
check 'an upload is still proxied' test "$(request /private-bucket/a -X PUT --data x)" = 200
# Other spellings of a tile address, and plain HTTP (redirected only where a browser can arrive).
request '//map-tiles/v1/15/1/2.png' >/dev/null
request '/MAP-TILES/v1/15/1/2.png' >/dev/null
request '/map-tiles%2fv1/15/1/2.png' >/dev/null
plain() {
  curl -s -o /dev/null -D "$tmp/headers" -w '%{http_code}' \
    --resolve "files.localhost:$http:127.0.0.1" "http://files.localhost:$http$1"
}
check 'plain HTTP redirects a tile' test "$(plain /map-tiles/v1/15/1/2.png)" = 308
check '  to HTTPS' header 'location: https://files.localhost/map-tiles/v1/15/1/2.png'
check 'plain HTTP redirects a storage path' test "$(plain /public-bucket/plain.jpg)" = 308
check 'plain HTTP refuses an upload' test "$(curl -s -o /dev/null -w '%{http_code}' \
  -X PUT --data x --resolve "files.localhost:$http:127.0.0.1" \
  "http://files.localhost:$http/private-bucket/a")" = 403
other() { # host [curl options]; status of a plain HTTP request to another site
  local host=$1
  shift
  curl -s -o /dev/null -w '%{http_code}' "$@" \
    --resolve "$host:$http:127.0.0.1" "http://$host:$http/x"
}
check 'plain HTTP to the API is refused' test "$(other api.localhost)" = 403
check '  whatever the method' test "$(other api.localhost -X POST --data x)" = 403
check 'the consoles still redirect' test "$(other admin.localhost)" = 308
check '  both of them' test "$(other merchant.localhost)" = 308

sleep 2
compose logs proxy >"$tmp/log" 2>&1
grep '"logger":"http.log.access' "$tmp/log" >"$tmp/access" || true
check 'the access log works (the storage path is in it)' grep -q '/public-bucket/photo.jpg' "$tmp/access"
check '  over plain HTTP too' grep -q '/public-bucket/plain.jpg' "$tmp/access"
# The ".." attempts above end outside /map-tiles/ and are logged like any storage request.
grep -i 'map-tiles' "$tmp/access" | grep -v '"uri":"/map-tiles/v1/[^"]*\(\.\.\|%2e%2e\)' \
  >"$tmp/leaks" || true
check 'and no line for a tile address' test ! -s "$tmp/leaks"
head -5 "$tmp/leaks"

exit "$failed"
