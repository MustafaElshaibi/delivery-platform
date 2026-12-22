# CLAUDE.md

@AGENTS.md

## Claude Code notes

`AGENTS.md` holds the rules; this file only adds what is specific to Claude Code, so the two never drift apart.

- While you work, run the tests for what you changed. Run the full relevant suites once at the end, because the integration and browser suites are slow. Re-run a passing suite only if the code it covers changed.
- For a migration, a money or ledger change, or a bug that is hard to reproduce, check as much as you need to.
- If you notice other work worth doing, list it at the end instead of doing it.
- `.claude/settings.json` blocks editing the approved plan, reading secret files, and commands that discard uncommitted work or wipe a database. If one is really needed, ask the owner to run it.
- In a cloud session, a stop hook runs `scripts/check.sh` when code changed, and a failure sends you back to fix it. It does not cover the integration, browser, OpenAPI or Flutter checks, so run the relevant ones yourself.
