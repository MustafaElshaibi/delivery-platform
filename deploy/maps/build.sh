#!/usr/bin/env bash
# Renders the map of one city into static PNG tiles (docs/maps.md). Needs bash and Docker only.
#
#   deploy/maps/build.sh [--bbox W,S,E,N] [--minzoom N] [--maxzoom N] [--date YYYYMMDD]
#                        [--version NAME] [--out DIR]
#
# Every option can also be set as an environment variable (BBOX, MINZOOM, MAXZOOM, BUILD_DATE,
# VERSION, OUT_DIR). The result is <out>/<version>/<z>/<x>/<y>.png. It appears only when every
# tile is good, and an existing version is never overwritten.
set -euo pipefail

PMTILES_IMAGE='protomaps/go-pmtiles:v1.31.2@sha256:06574f01f55a78f78f887bc7ebf729a5c093c0d6e17d9876300cfcb0758b59d3'
RENDER_IMAGE='maptiler/tileserver-gl:v5.8.0@sha256:927d17fd850e406a837dfb7ea9028c92ab25acc84a6a9d300a6d2c0fddd32102'

dir=$(cd "$(dirname "$0")" && pwd)
bbox=${BBOX:-44.75,12.70,45.25,13.05} # Aden
minzoom=${MINZOOM:-8}
maxzoom=${MAXZOOM:-16}
date=${BUILD_DATE:-}
version=${VERSION:-}
out=${OUT_DIR:-$dir/../map-tiles}

die() {
  echo "build.sh: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "$1 needs a value (see the head of this file)"
  case $1 in
    --bbox) bbox=$2 ;;
    --minzoom) minzoom=$2 ;;
    --maxzoom) maxzoom=$2 ;;
    --date) date=$2 ;;
    --version) version=$2 ;;
    --out) out=$2 ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done

number='-?[0-9]+(\.[0-9]+)?'
[[ $bbox =~ ^$number,$number,$number,$number$ ]] || die "bbox must be west,south,east,north: $bbox"
[[ $minzoom =~ ^[0-9]+$ && $maxzoom =~ ^[0-9]+$ ]] || die 'zooms must be whole numbers'
((minzoom <= maxzoom && maxzoom <= 18)) || die 'zooms must satisfy minzoom <= maxzoom <= 18'
[[ -z $date || $date =~ ^[0-9]{8}$ ]] || die "date must be YYYYMMDD: $date"
[[ -z $version || $version =~ ^[0-9A-Za-z_-]+$ ]] || die 'version: letters, digits, - and _ only'
command -v docker >/dev/null || die 'Docker is required'

# Downloads pass the proxy variables on when they are set. A proxy on this machine's loopback is
# only reachable from the host network. A custom CA file (SSL_CERT_FILE) is mounted read only.
net=()
for name in HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy; do
  [ -z "${!name:-}" ] || net+=(-e "$name")
done
if [[ ${HTTPS_PROXY:-${https_proxy:-}} =~ //(127\.0\.0\.1|localhost)[:/] ]]; then
  net+=(--network host)
fi
if [ -n "${SSL_CERT_FILE:-}" ] && [ -r "${SSL_CERT_FILE:-}" ]; then
  net+=(-v "$SSL_CERT_FILE:/ca.pem:ro" -e SSL_CERT_FILE=/ca.pem -e NODE_EXTRA_CA_CERTS=/ca.pem)
fi

mkdir -p "$out"
out=$(cd "$out" && pwd)
work=$(mktemp -d "$out/.build-XXXXXX")
id="wassel-maps-$$-${work##*-}"
cleanup() {
  docker rm -f "$id-get" "$id-render" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

user=(--user "$(id -u):$(id -g)")
# Node in the render image, with network access, for the downloads.
fetch() {
  docker run --rm --name "$id-get" "${user[@]}" "${net[@]}" -e NODE_USE_ENV_PROXY=1 \
    -v "$dir:/scripts:ro" -v "$work:/data" --entrypoint node "$RENDER_IMAGE" \
    /scripts/fetch.mjs "$@"
}

started=$(date +%s)
[ -n "$date" ] || date=$(fetch newest)
version=${version:-$date}
[ ! -e "$out/$version" ] ||
  die "$out/$version exists already; a new map needs a new name (--version $version-2)"

echo "map build $version: bbox $bbox, zooms $minzoom-$maxzoom, data of $date"
echo '1/3 extracting the city from the daily build'
docker run --rm --name "$id-get" "${user[@]}" "${net[@]}" -v "$work:/data" "$PMTILES_IMAGE" \
  extract "https://build.protomaps.com/$date.pmtiles" /data/city.pmtiles --bbox="$bbox"

echo '2/3 fetching and checking the fonts'
fetch fonts /scripts/fonts.sha256 /data/fonts

echo '3/3 rendering'
mkdir "$work/styles" "$work/tiles"
cp "$dir/style/ar.json" "$work/styles/ar.json"
cp "$dir/tileserver.json" "$work/config.json"
cp "$dir/render.mjs" "$work/render.mjs"
# No network at all: the renderer is reached only from inside its own container.
docker run -d --name "$id-render" "${user[@]}" --network none -e HOME=/tmp \
  -v "$work:/data" "$RENDER_IMAGE" --config /data/config.json >/dev/null
if ! docker exec -e BBOX="$bbox" -e MINZOOM="$minzoom" -e MAXZOOM="$maxzoom" \
  -e BUILD_DATE="$date" "$id-render" node /data/render.mjs; then
  docker logs --tail 40 "$id-render" >&2
  die 'rendering failed; nothing was published'
fi
# The server only logs a missing glyph range and draws the label without those letters.
docker logs "$id-render" >"$work/server.log" 2>&1
if grep -q 'Font not found' "$work/server.log"; then
  grep 'Font not found' "$work/server.log" | sort -u | head -20 >&2
  die 'the labels need glyph ranges missing from fonts.sha256; nothing was published'
fi

# -T: never move into an existing directory (a build of the same version that finished first).
mv -T "$work/tiles" "$out/$version"
echo "done in $(($(date +%s) - started)) s: $out/$version"
du -sh "$out/$version"
