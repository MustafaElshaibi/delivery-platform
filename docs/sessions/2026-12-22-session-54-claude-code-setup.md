# Session 54: Claude Code setup (`claude/claude-code-setup`)

A separate session with no product code. The handover for ongoing work is [session 54](2026-12-22-session-54.md).

- `.claude/settings.json` blocks what cannot be undone: editing the approved plan, reading `deploy/env/*.env` and key files, `git reset --hard`, `git clean`, plain force-push, and deleting the default local volumes. `--force-with-lease`, `git checkout -- <file>` and trial Compose projects (`-p`) still work.
- `pnpm rules:check` (`scripts/check-protected.mjs`) fails when the plan or a migration already on `main` changed, or when pnpm's release-age rule has exceptions. It is not in CI yet: CI checks out one commit, and the check needs history.
- `.claude/skills/verify/SKILL.md` holds the local gate. `AGENTS.md` §4 says how much to test.
- Verified: the deny rules with 19 harmless calls in Bash and PowerShell, the script with four deliberate violations and one new migration, and `pnpm lint`, `pnpm typecheck` and `pnpm format:check` on the whole repository. No test suite was run: no product code changed.
