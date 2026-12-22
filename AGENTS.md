# AGENTS.md: Rules for AI development assistants

These rules are shared by every AI coding assistant working in this repository (Claude Code reads them through `CLAUDE.md`). They implement plan §27. When a rule here conflicts with a convenience, the rule wins.

## 1. Where to look

- **Starting work:** read the top entry of `PROGRESS.md`, the newest note in `docs/sessions/`, and the `TASKS.md` rows you will work on. `TASKS.md` and the plan are very large, so search them for the task ID or section instead of reading them whole. Below its top entry, `PROGRESS.md` is history: check a claim there against the code before relying on it.
- **Requirements:** `delivery_platform_final_technical_plan.md` (in Arabic) is the approved plan. Never edit it; approved deviations live in `docs/open-decisions.md` and `docs/adr/`.
- **Status:** `TASKS.md` is the authoritative tracker; `IMPLEMENTATION_PLAN.md` is the phased roadmap.
- **Module docs:** `docs/README.md` is the index. Read the document for the module you are changing.
- **Ending a session:** update `TASKS.md` (status and evidence) and `PROGRESS.md`, update `CHANGELOG.md` if behaviour or contracts changed, and write `docs/sessions/<date>-session-<n>.md`.

## 2. Architecture rules (details in `docs/architecture.md`)

- **Modular monolith.** `apps/api` is one codebase with two entrypoints, the HTTP API and the worker. No microservices, Kubernetes or extra databases without approval.
- **PostgreSQL is the source of truth.** Redis/BullMQ, Socket.IO and push notifications never hold authoritative state, because they can lose it.
- **Module boundaries:**
  - A module owns its tables (owners are listed in `docs/database-erd.md`). Other modules use its exported public service or a `*.public.ts` contract, never its repositories or tables.
  - No circular imports between modules.
  - Cross-module consistency uses one DB transaction when a single business operation requires it (plan §6.4). Otherwise it uses outbox events.
  - Create `domain/`, `application/`, `infrastructure/` and `presentation/` folders in a module only when needed (plan §6.3).
- **Domain code** must not import NestJS, Prisma, Redis, HTTP or provider SDKs. Raise `DomainError` (`src/common/errors/domain-error.ts`) with a stable `code`.
- **Reliable side effects:** write an outbox row with `OutboxWriter.append(tx, …)` in the same transaction as the business change. Never call external services (push, SMS, email, payment) inside a request transaction, and never publish to BullMQ directly from a use case: either one can act on a change that then rolls back.

## 3. Commands

The root `package.json` lists the scripts. What it does not tell you:

```sh
bash scripts/check.sh                      # fast gate, no database: types, lint, format, API and web unit tests
pnpm infra:up && pnpm db:migrate:test      # needed before test:integration and the browser suites; also needs .env.test
pnpm lint && pnpm format:check && pnpm typecheck
pnpm test:unit                             # API only; test:e2e needs no database
pnpm --filter @dp/admin-web test           # same for @dp/merchant-web; test:e2e runs Playwright
pnpm openapi:export && pnpm openapi:lint   # after an API change
pnpm mobile:get && pnpm mobile:generate    # before mobile:analyze and mobile:test

# One integration file, from apps/api after `pnpm prisma:generate`
node --experimental-vm-modules node_modules/jest/bin/jest.js -c jest.integration.config.js --runInBand test/integration/orders.int-spec.ts
```

- The integration and browser suites share one test database and take a lock on it, so run them one after another. Its rows survive between runs; `docs/testing.md` explains how to write tests for that.
- Tests run on ESM Jest, where `jest.mock()` does not work. Substitute dependencies through Nest DI (`overrideProvider` or custom providers).
- Package scripts run through pnpm's shell emulator, so `VAR=value cmd` also works in them on Windows, the main development machine.
- The API's CLI scripts (`admin:bootstrap`, `secrets:generate` and similar) run from `dist/`, so run `pnpm build` first.
- `prisma migrate dev` waits for input when it finds drift. Run it with stdin closed and a timeout.

## 4. Definition of Done for any change

1. The change is the smallest complete vertical slice, including validation, authorization and error handling.
2. Tests cover the normal case, the negative cases, and concurrency where relevant. Anything that depends on PostgreSQL or Redis behaviour is tested against the **real** services (`test/integration`).
3. `pnpm lint`, `pnpm format:check`, `pnpm typecheck` and the relevant test suites pass. Report the actual output. Never claim a skipped or blocked test passed.
4. When the API changes, DTOs, Swagger decorators, the exported `openapi.json` and `docs/api-contracts.md` change with it.
5. `TASKS.md` has the status and evidence, and the relevant docs are updated. Mark a task `DONE` only when its acceptance criteria are verified.

Run these checks locally even when CI is configured, and look at the run itself before you report CI as passed: GitHub Actions runs have been stopping within seconds because of billing.

## 5. Database and migration policy

- Every schema change is a reviewed Prisma migration under `apps/api/prisma/migrations`. **Never edit a migration that has been applied to a shared environment.** Create a new one instead.
- Use `prisma migrate dev --create-only`, review the SQL, and then append hand-written SQL for anything Prisma cannot express: CHECK constraints, partial or GiST indexes, triggers, PostGIS. Integration tests must prove those constraints work.
- **Money:** `BIGINT` minor units plus a currency code. Never `float`, `double` or JS floating-point arithmetic for money. Rounding and allocation follow D-003a (`docs/pricing-and-inventory.md`).
- Financial and audit rows are immutable. Corrections are reversing entries.
- Never cascade-delete historical order data. Soft-delete only where a documented policy says so.
- Migrations run in production as a deliberate deploy step (`migrate` image target), not at API startup.
- Destructive operations (dropping a table or column, data deletion, reset) on any shared database require explicit owner approval.

## 6. Security rules

- Treat every client as untrusted. The server computes prices, totals, roles, payment results and state transitions (plan §4.4).
- **Authorization:** check role **and** ownership/membership on every resource access. Hiding a button is not access control.
- **Routes are authenticated by default.** Use `@Public()` only for endpoints that must work without a session (it also marks the OpenAPI operation public). Use `@RequirePermissions(...)` with permission constants, never role names, plus an ownership check in the service.
- Validate all input with class-validator DTOs.
- **Secrets:** never commit secrets. `.env*` files are git-ignored except the `*.example` templates.
- **Never log** tokens, passwords, OTPs, card data or full addresses. Pino redaction is configured in `platform/logging`. Extend it when new sensitive fields appear.
- **Error responses:** use the standard envelope with a stable `code`. Never leak stack traces or internal messages.
- **Webhooks:** verify the provider signature, de-duplicate events, and never trust the browser's success page.

## 7. Decision policy

- Do **not** change the stack, the architecture, the MVP scope, financial or settlement rules, the auth architecture, or order/delivery/payment lifecycle rules. Do not pick paid providers or add costly infrastructure without owner approval. Record the question in `docs/open-decisions.md` and continue with independent work.
- Small, reversible engineering choices are allowed. Record notable ones as an ADR in `docs/adr/`.
- Never implement an unapproved assumption as a final business rule. Use configuration and a `D-xxx` reference instead.
- Do not rewrite working subsystems or swap core tools (NestJS, Prisma, TanStack, Flutter, BullMQ) without a documented reason and approval.

## 7a. Dependencies

- pnpm 12 enforces a minimum release age (packages must be at least a day old). When an install fails on it, choose an older version. **Never add `minimumReleaseAgeExclude` entries.** pnpm may add them automatically during `pnpm add`, so review `pnpm-workspace.yaml` after every install and remove them. Exceptions are an owner decision.
- Verify peer-dependency compatibility (`pnpm peers check`) and record version findings in ADR-0002.

## 8. Git and language

- Make small, logically grouped commits. Do not push, deploy or force-push without the owner's authorization.
- Never commit `.env`, credentials, generated clients (`apps/api/src/generated`) or build output.
- Write documentation and code identifiers in English.
