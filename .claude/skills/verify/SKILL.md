---
name: verify
description: Run this repository's local merge gate, or the part of it a change needs. Use before calling a change done, before merging a branch, or when asked to verify, run the gate or check everything passes.
---

# Verify a change

CI may be unavailable, so this local run is often the only gate. `docs/testing.md` explains the suites and `.github/workflows/ci.yml` is the full list of checks. If this file disagrees with them, they win.

## How much to run

- While working: the tests for what you changed, once.
- Before handing over a branch: every row below that applies, once, on the final code. After a fix, re-run only what the fix touches.
- Migrations, money, concurrency, or a bug that is hard to reproduce: check as much as you need to.

## Setup in a new worktree

Run `pnpm install --frozen-lockfile` and `pnpm prisma:generate` (in `apps/api`). `.env.test` is git-ignored, so create it from `.env.test.example`. Give it its own `*_test` database, Redis database number and `E2E_API_PORT`/`E2E_WEB_PORT` if another session may be testing at the same time. Then run `pnpm db:migrate:test`.

## Checks

| When | Command |
|---|---|
| Always | `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm rules:check` |
| API code | `pnpm test:unit`, `pnpm test:e2e`, `pnpm test:integration` |
| Schema or migration | `pnpm --filter @dp/api db:drift` |
| API contract | `pnpm openapi:export` (no diff left over), `pnpm openapi:lint` |
| A web console, or an API route it uses | `pnpm --filter @dp/admin-web test` and `test:e2e`; the same for `@dp/merchant-web` |
| Mobile code, or the API contract | `pnpm mobile:generate`, `pnpm mobile:analyze`, `pnpm mobile:test` |
| Before a merge | `pnpm build` |

- Lint, format, typecheck and unit tests can run in parallel. Integration and browser suites lock the test database: run one at a time per database.
- Socket.IO uses the same Redis channels in every database number, so parallel runs can disturb each other's realtime tests. Re-run a realtime failure alone before calling it a defect.
- If the full integration run is too slow or runs out of memory, run the files one process each (command in `docs/testing.md`), split over two test databases.
- `rules:check` compares with `origin/main`, so fetch first. It fails when the approved plan or a migration already on `main` changed. If that was intended, stop and ask the owner.

## Report

Give each check with its counts. List what failed, was skipped or was not run, and why. Do not claim a CI run that did not happen.
