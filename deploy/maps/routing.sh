#!/usr/bin/env bash
# Prepares the road network for our own routing server (docs/maps.md, section 8). Needs bash and
# Docker only, and about 1 GB of memory for Yemen.
#
#   deploy/maps/routing.sh [--osm URL_OR_FILE] [--version NAME] [--out DIR]
#
# The default is Geofabrik's daily extract of Yemen. The result, which appears only when every step
# worked, is <out>/<version>/roads.osrm*. An existing version is never overwritten.
set -euo pipefail

# The newest version with a published image that starts as an ordinary user with a read-only disk.
OSRM_IMAGE='osrm/osrm-backend:v5.25.0@sha256:bdfa60e64ae1376bff6ff5605991be50600132a27469a4a9e77c23afd3a6d555'

dir=$(cd "$(dirname "$0")" && pwd)
osm='https://download.geofabrik.de/asia/yemen-latest.osm.pbf'
version=$(date -u +%Y%m%d)
out=$dir/../map-routing

die() {
  echo "routing.sh: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "$1 needs a value (see the head of this file)"
  case $1 in
    --osm) osm=$2 ;;
    --version) version=$2 ;;
    --out) out=$2 ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[[ $version =~ ^[0-9A-Za-z_-]+$ ]] || die 'version: letters, digits, - and _ only'
command -v docker >/dev/null || die 'Docker is required'

mkdir -p "$out"
out=$(cd "$out" && pwd)
[ ! -e "$out/$version" ] || die "$out/$version exists already; use --version $version-2"
work=$(mktemp -d "$out/.build-XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ $osm =~ ^https:// ]]; then
  echo "1/2 downloading $osm"
  curl -fsSL --retry 3 -o "$work/roads.osm.pbf" "$osm"
else
  [ -f "$osm" ] || die "no such file: $osm"
  cp "$osm" "$work/roads.osm.pbf"
fi

echo '2/2 preparing the roads'
osrm() {
  docker run --rm --network none --user "$(id -u):$(id -g)" -v "$work:/data" "$OSRM_IMAGE" "$@" \
    >>"$work/build.log" 2>&1 || {
    tail -20 "$work/build.log" >&2
    die "$1 failed; nothing was published"
  }
}
osrm osrm-extract -p /opt/car.lua /data/roads.osm.pbf
osrm osrm-partition /data/roads.osrm
osrm osrm-customize /data/roads.osrm

rm "$work/roads.osm.pbf"
chmod -R a+rX "$work"
mv -T "$work" "$out/$version"
echo "done: $out/$version ($(du -sh "$out/$version" | cut -f1))"
