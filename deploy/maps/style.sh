#!/usr/bin/env bash
# Regenerates style/<design>-{light,dark}-{ar,en}.json with the pinned style package. Needs Docker and npm
# registry access.
set -euo pipefail
dir=$(cd "$(dirname "$0")" && pwd)
# The same digest-pinned image build.sh renders with; it has Node and npm.
image=$(sed -n "s/^RENDER_IMAGE='\(.*\)'$/\1/p" "$dir/build.sh")
ca=()
if [ -n "${SSL_CERT_FILE:-}" ] && [ -r "${SSL_CERT_FILE:-}" ]; then
  ca=(-v "$SSL_CERT_FILE:/ca.pem:ro" -e NODE_EXTRA_CA_CERTS=/ca.pem)
fi
docker run --rm --network host --user "$(id -u):$(id -g)" "${ca[@]}" \
  -e HOME=/tmp -e HTTP_PROXY -e HTTPS_PROXY -e NO_PROXY \
  -v "$dir/style:/style" --entrypoint sh "$image" -c '
    set -eu
    mkdir /tmp/gen && cd /tmp/gen
    npm install --no-save --no-package-lock --ignore-scripts --no-audit --no-fund \
      @protomaps/basemaps@5.7.2 >/dev/null
    cp /style/*.mjs . && node generate.mjs /style'
echo "wrote $dir/style/<design>-{light,dark}-{ar,en}.json"
