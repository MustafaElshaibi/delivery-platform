#!/usr/bin/env bash
# Stop hook: in a cloud session, Claude cannot finish while scripts/check.sh fails.
# Exit 0 lets it stop, exit 2 sends it back with what is on stderr. Any other code is ignored.

[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
cd "$CLAUDE_PROJECT_DIR" || exit 2
state=$(git rev-parse --absolute-git-dir) || exit 2

# Only code changes need the checks, so a question or a documentation edit ends without a wait.
code=(':(exclude)*.md')
base=$(git merge-base origin/main HEAD 2>/dev/null)
if [ -n "$base" ] && git diff --quiet "$base" -- . "${code[@]}" &&
  [ -z "$(git ls-files --others --exclude-standard -- . "${code[@]}")" ]; then
  exit 0
fi

# Nothing to repeat when this exact code already passed, committed or not.
index=$(mktemp -u)
fingerprint=$(GIT_INDEX_FILE=$index git add -A -- . "${code[@]}" && GIT_INDEX_FILE=$index git write-tree) ||
  fingerprint=unknown-$RANDOM
rm -f "$index"
[ "$fingerprint" = "$(cat "$state/check-passed" 2>/dev/null)" ] && exit 0

if bash scripts/check.sh >"$state/check.log" 2>&1 </dev/null; then
  echo "$fingerprint" >"$state/check-passed"
  rm -f "$state/check-tries"
  exit 0
fi

# After three failed rounds, let Claude stop so that a check that cannot pass does not loop.
echo try >>"$state/check-tries"
if [ "$(wc -l <"$state/check-tries")" -gt 3 ]; then
  rm -f "$state/check-tries"
  echo '{"systemMessage": "scripts/check.sh still fails after three rounds of fixes."}'
  exit 0
fi

echo "scripts/check.sh failed:" >&2
tail -n 80 "$state/check.log" | tail -c 8000 >&2
echo "If a check is wrong or needs something you cannot reach, do not work around it. Say what is blocking you." >&2
# Claude Code treats empty stdout with "no such file" on stderr as a missing hook script.
echo "Checks failed"
exit 2
