# CLAUDE.md

@AGENTS.md

## Claude Code–specific notes

- The shared rules above (from `AGENTS.md`) are authoritative; this file only adds Claude-specific workflow notes, so the two never drift apart.
- Session start: read `PROGRESS.md`, the newest file in `docs/sessions/`, then the `TASKS.md` entries you will work on.
- Session end: update `TASKS.md` (status + evidence), `PROGRESS.md`, `CHANGELOG.md` (if behaviour/contracts changed) and write `docs/sessions/<date>-session-<n>.md`.
- Windows dev machine: shell scripts in `package.json` run through pnpm's shell emulator (`shellEmulator: true`), so `VAR=value cmd` syntax works cross-platform. Files use LF endings (`.gitattributes`).
- Tests run on ESM Jest (`node --experimental-vm-modules`). `jest.mock()` does not work for ESM modules — substitute dependencies through Nest DI (`overrideProvider` / custom providers) instead.
- The original plan is written in Arabic; documentation in this repo is in English. Keep code identifiers in English.
