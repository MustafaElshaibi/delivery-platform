#!/usr/bin/env bash
# A version tag never moves to another image (release-images.yml).
#   version-tag-state.sh <registry/name:version> <commit>
# Prints `absent` (build and push it) or `published` (this commit already has it: push nothing).
# Fails when the tag holds another commit, or when the registry gives no clear answer.
set -euo pipefail
ref=$1
commit=$2

if ! image=$(docker buildx imagetools inspect "$ref" --format '{{json .Image}}' 2>&1); then
  if grep -qiE '(: not found$|manifest unknown|name unknown)' <<<"$image"; then
    echo absent
    exit 0
  fi
  echo "::error::could not tell whether $ref exists: $image" >&2
  exit 1
fi

# The revision label of every platform in the image.
revisions=$(jq -r '[.. | objects | ."org.opencontainers.image.revision"? // empty] | unique | join(" ")' <<<"$image")
if [ "$revisions" != "$commit" ]; then
  echo "::error::$ref is already published from commit '${revisions:-unknown}'; publish a new version" >&2
  exit 1
fi
echo published
