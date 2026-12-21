# AGENTS.md: Rules for AI development assistants

These rules are shared by every AI coding assistant working in this repository (Claude Code reads them through `CLAUDE.md`). They implement plan §27. When a rule here conflicts with a convenience, the rule wins.

## 1. Sources of truth (read before working)

1. `delivery_platform_final_technical_plan.md` is the approved plan. **Never edit it.** Approved deviations live in `docs/open-decisions.md` and `docs/adr/`.
2. `IMPLEMENTATION_PLAN.md` is the phased roadmap. `TASKS.md` is the authoritative task tracker.
3. `PROGRESS.md` and the latest note in `docs/sessions/` record where the last session stopped.
4. Read the relevant `docs/*.md` for the module you are touching. Start from `docs/README.md` for the index.

At the start of each session, read `PROGRESS.md`, the newest note in `docs/sessions/`, then only the `TASKS.md` entries you will work on. Open the plan and roadmap at the sections your task needs, not end to end. Before ending a session, update `TASKS.md` and `PROGRESS.md`, and add a session note.

## 2. Architecture (summary; details in `docs/architecture.md`)

- **Modular monolith.** One NestJS 12 (ESM) codebase in `apps/api` with two entrypoints: `src/main.ts` for the HTTP API and `src/worker.main.ts` for the worker (outbox relay, BullMQ, scheduled jobs). No microservices, Kubernetes or extra databases without approval.
- **PostgreSQL** (Prisma 7.10 + `@prisma/adapter-pg`) is the source of truth. Redis/BullMQ, Socket.IO and push notifications never hold authoritative state.
- **Layout:**
  - `src/platform/` holds cross-cutting infrastructure: database, Redis, HTTP pipeline, logging, messaging, idempotency and audit.
  - `src/modules/<module>/` holds business modules. Each module creates `domain/`, `application/`, `infrastructure/` and `presentation/` folders **only when needed** (plan §6.3).
- **Module boundaries:**
  - A module owns its tables (owners are listed in `docs/database-erd.md`).
  - Other modules use its exported public service or a `*.public.ts` contract, never its repositories or tables.
  - No circular imports between modules.
  - Cross-module consistency uses one DB transaction when a single business operation requires it (plan §6.4). Otherwise it uses outbox events.
- **Domain code** must not import NestJS, Prisma, Redis, HTTP or provider SDKs. Raise `DomainError` (`src/common/errors/domain-error.ts`) with a stable `code`.
- **Reliable side effects:** write an outbox row with `OutboxWriter.append(tx, …)` in the same transaction as the business change. Never call external services (push, SMS, email, payment) inside a request transaction. Never publish to BullMQ directly from a use case.

## 3. Commands

```powershell
pnpm install                 # pnpm 12; build scripts are allow-listed in pnpm-workspace.yaml
pnpm infra:up                # PostgreSQL/PostGIS + Redis (Docker, bound to 127.0.0.1)
pnpm db:migrate              # prisma migrate dev on the dev database
pnpm db:migrate:test         # apply migrations to the *_test database
pnpm dev                     # API with watch   → http://localhost:3000/api/v1/health/live
pnpm dev:worker              # worker with watch
pnpm lint; pnpm format:check; pnpm typecheck
pnpm test:unit; pnpm test:e2e; pnpm test:integration   # integration needs infra:up
pnpm build; pnpm openapi:export; pnpm openapi:lint
pnpm --filter @dp/api admin:bootstrap -- --email <e>   # first super admin (password from BOOTSTRAP_ADMIN_PASSWORD)
pnpm --filter @dp/api secrets:generate                 # JWT key, OTP HMAC secret, MFA key for one environment
```

## 4. Definition of Done for any change

1. Read the related plan sections, docs and existing code first. State which files will change and why.
2. Implement the smallest complete vertical change, including validation, authorization and error handling.
3. Add tests covering the normal case, the negative cases, and concurrency where relevant. Anything that depends on PostgreSQL or Redis behaviour is tested against the **real** services (`test/integration`).
4. `pnpm lint`, `pnpm format:check`, `pnpm typecheck` and the relevant test suites pass. Report the actual output. Never claim a skipped or blocked test passed.
5. When the API changes, also update DTOs, Swagger decorators and `pnpm openapi:export` (CI fails on a stale `openapi.json`), plus `docs/api-contracts.md`.
6. Update `TASKS.md` with the status and evidence, and update the relevant docs. Mark a task `DONE` only when its acceptance criteria are verified.

## 5. Database and migration policy

- Every schema change is a reviewed Prisma migration under `apps/api/prisma/migrations`. **Never edit a migration that has been applied to a shared environment.** Create a new one instead.
- Use `prisma migrate dev --create-only`, review the SQL, and then append hand-written SQL for anything Prisma cannot express: CHECK constraints, partial or GiST indexes, triggers, PostGIS. Integration tests must prove those constraints work.
- **Money:** `BIGINT` minor units plus a currency code. Never `float`, `double` or JS floating-point arithmetic for money. The final rules are pending D-003.
- Financial and audit rows are immutable. Corrections are reversing entries.
- Never cascade-delete historical order data. Soft-delete only where a documented policy says so.
- Migrations run in production as a deliberate deploy step (`migrate` image target), not at API startup.
- Destructive operations (dropping a table or column, data deletion, reset) on any shared database require explicit owner approval.

## 6. Security rules

- Treat every client as untrusted. The server computes prices, totals, roles, payment results and state transitions (plan §4.4).
- **Authorization:** check role **and** ownership/membership on every resource access. Hiding a button is not access control.
- **Routes are authenticated by default.** Use `@Public()` only for endpoints that must work without a session (it also marks the OpenAPI operation public). Use `@RequirePermissions(...)` with permission constants, never role names, plus an ownership check in the service.
- Validate all input with class-validator DTOs. Unknown fields are rejected (`forbidNonWhitelisted`).
- **Secrets:** never commit secrets. `.env*` files are git-ignored except the `*.example` templates.
- **Never log** tokens, passwords, OTPs, card data or full addresses. Pino redaction is configured in `platform/logging`. Extend it when new sensitive fields appear.
- **Error responses:** use the standard envelope with a stable `code`. Never leak stack traces or internal messages.
- No `any`. `@typescript-eslint/no-explicit-any` is an error.
- **Webhooks:** verify the provider signature, de-duplicate events, and never trust the browser's success page.

## 7. Decision policy

- Do **not** change the stack, the architecture, the MVP scope, financial or settlement rules, the auth architecture, or order/delivery/payment lifecycle rules. Do not pick paid providers or add costly infrastructure without owner approval. Record the question in `docs/open-decisions.md` and continue with independent work.
- Small, reversible engineering choices are allowed. Record notable ones as an ADR in `docs/adr/`.
- Never implement an unapproved assumption as a final business rule. Use configuration and a `D-xxx` reference instead.
- Do not rewrite working subsystems or swap core tools (NestJS, Prisma, TanStack, Flutter, BullMQ) without a documented reason and approval.

## 7a. Dependencies

- pnpm 12 enforces a minimum release age (packages must be at least a day old). When an install fails on it, choose an older version. **Never add `minimumReleaseAgeExclude` entries.** pnpm may add them automatically during `pnpm add`, so review `pnpm-workspace.yaml` after every install and remove them. Exceptions are an owner decision.
- Verify peer-dependency compatibility (`pnpm peers check`) and record version findings in ADR-0002.

## 8. Git

- Make small, logically grouped commits. Do not push, deploy or force-push without the owner's authorization.
- Never commit `.env`, credentials, generated clients (`apps/api/src/generated`) or build output.
