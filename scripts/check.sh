#!/usr/bin/env bash
# Fast checks that need no database or Docker: types, lint, format and unit tests.
# The Claude Code stop hook runs this in cloud sessions (.claude/hooks/on-stop.sh); it also runs by
# hand on Linux, macOS or Git Bash. It is not the merge gate: the integration, e2e, browser,
# OpenAPI and Flutter checks are in .github/workflows/ci.yml.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1

# Cloud containers default to an older Node; use the major version in .node-version if installed.
node_major=$(cut -d. -f1 .node-version)
if [ "$(node -p 'process.versions.node.split(".")[0]')" != "$node_major" ] && [ -x "/opt/node$node_major/bin/node" ]; then
  export PATH="/opt/node$node_major/bin:$PATH"
fi

# An older global pnpm downloads the pinned version without running its install script. What is
# left cannot be started from inside a package script ("Exec format error"), so install it properly.
pnpm_version=$(node -p 'require("./package.json").packageManager.split("@")[1].split("+")[0]')
if [ "$(cd / && pnpm --version 2>/dev/null)" != "$pnpm_version" ]; then
  tools="${XDG_CACHE_HOME:-$HOME/.cache}/wassel-check/pnpm-$pnpm_version"
  if [ ! -x "$tools/node_modules/.bin/pnpm" ]; then
    echo "Installing pnpm $pnpm_version"
    npm install --prefix "$tools" --no-audit --no-fund --loglevel=error "pnpm@$pnpm_version" || exit 1
  fi
  export PATH="$tools/node_modules/.bin:$PATH"
fi

logs=$(mktemp -d)
trap 'rm -rf "$logs"' EXIT
failed=()

# run <name> <command...>: keeps the output and the exit code for report.
run() {
  local name=$1 start=$SECONDS
  shift
  "$@" >"$logs/$name.log" 2>&1 </dev/null
  echo "$? $((SECONDS - start))" >"$logs/$name.result"
}

report() {
  local name code seconds
  for name in "$@"; do
    code=1 seconds='?'
    read -r code seconds <"$logs/$name.result"
    if [ "$code" = 0 ]; then
      echo "ok      $name (${seconds}s)"
    else
      echo "FAILED  $name (${seconds}s)"
      tail -n 40 "$logs/$name.log"
      failed+=("$name")
    fi
  done
}

run install pnpm install --frozen-lockfile
report install
if [ ${#failed[@]} -gt 0 ]; then exit 1; fi

# First and alone: it generates the Prisma client and builds the API client the tests import.
run typecheck pnpm typecheck
report typecheck

run lint pnpm lint &
run format pnpm format:check &
run api-unit pnpm test:unit &
wait
run admin-web-unit pnpm --filter @dp/admin-web test &
run merchant-web-unit pnpm --filter @dp/merchant-web test &
wait
report lint format api-unit admin-web-unit merchant-web-unit

if [ ${#failed[@]} -gt 0 ]; then
  echo "Failed: ${failed[*]}"
  exit 1
fi
echo "All fast checks passed."
