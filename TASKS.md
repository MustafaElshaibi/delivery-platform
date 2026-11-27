# TASKS — Authoritative Task Tracker

Format: each task lists **§** (plan section), **Phase**, **Pri**, **Deps**, **Status**, then Description / Requirements / Acceptance / Evidence / Blockers.
Statuses: `TODO` · `IN_PROGRESS` · `BLOCKED` · `IN_REVIEW` · `DONE` · `DEFERRED`.
A task is `DONE` only when its acceptance criteria are verified; evidence must name the command/test that proved it. Documentation tasks never count toward feature completion.

## Progress summary

_Last updated: 2026-11-27 (end of session 24: live updates over Socket.IO for the merchant board, the courier app and the customer app). Counts are computed from the rows below (per section). Implemented: platform foundation, identity & access with application-scoped sessions, addresses, ledger engine, geography and markets, merchants/branches/memberships, catalog and inventory, admin-web (incl. couriers, deliveries, policies, courier cash), merchant-web with the order board and delivery status, Phase 4 core, Phase 6 for platform couriers, database-backed business policies (DC-001). Mobile foundation: Dart client, pub workspace, shared session layer and both app shells (session 18). Customer app sign-in, registration, phone verification and password reset in Arabic/RTL (session 19). Customer browse, cart and cash checkout (session 20). Courier sign-in, availability and foreground location (session 21). Courier offers and delivery flow; first end-to-end order delivered on a phone (session 22). Courier on duty in the background with offer alerts (session 23). Live updates (T-RT-001/002) with the merchant chime and live order status in both apps (session 24). Next: in-app notification records (T-NOTIFY-001), push when the app is closed (T-NOTIFY-003, needs a Firebase project), merchant-web Arabic (T-WEB-012)._

| Phase | Total | Done | In review | In progress | Blocked | Todo |
|---|---|---|---|---|---|---|
| Cross-cutting: business policies | 4 | 2 | 0 | 0 | 0 | 2 |
| P0 Requirements & contracts | 11 | 3 | 2 | 1 | 2 | 3 |
| P1 Foundation | 20 | 20 | 0 | 0 | 0 | 0 |
| P2 Identity & access | 24 | 19 | 0 | 1 | 0 | 4 |
| P3 Merchants & catalog | 18 | 14 | 0 | 0 | 2 | 2 |
| P4 Cart, pricing, orders | 12 | 10 | 0 | 2 | 0 | 0 |
| P5 Merchant ops | 7 | 5 | 0 | 1 | 1 | 0 |
| P6 Dispatch & delivery | 15 | 10 | 0 | 2 | 0 | 3 |
| P7 Notifications | 8 | 0 | 0 | 0 | 5 | 3 |
| P8 Payments & settlements | 12 | 0 | 0 | 1 | 8 | 3 |
| P9 Applications | 19 | 8 | 0 | 3 | 6 | 2 |
| P10 Perf, security, pilot | 10 | 0 | 0 | 0 | 9 | 1 |
| **Total** | **160** | **91** | **2** | **11** | **33** | **23** |

`BLOCKED` in P2–P10 means "waiting on an upstream phase and/or an open decision"; the specific blocker is listed per task.

---

## Cross-cutting — Business policies (DC-001, session 15)

| ID | Task | Plan | Pri | Deps | Status | Acceptance / evidence |
|---|---|---|---|---|---|---|
| T-CONFIG-001 | Policy store, typed registry and resolution | DC-001, DC-004 | P0 | — | DONE | DONE (session 15, ADR-0012): append-only `policy_revisions` (real foreign keys per scope, CHECKs, immutability trigger, REVOKE), typed registry with units, ranges and cross-field rules, precedence COURIER > STORE > CITY > MARKET > PLATFORM, optimistic concurrency, audit with previous and new values, read in the caller's transaction. Moved off env: dispatch radii/timing/escalation, preparation-aware dispatch (10-min lead time) and dispatch on early READY, order acceptance, quote validity, D-021 limits, invitation validity (24 h), unreachable-customer rule, courier cash limit. Evidence: policies.int-spec.ts (8 tests), policy-registry.spec.ts |
| T-CONFIG-002 | Admin Policies and Courier cash pages | DC-001, D-012 | P0 | T-CONFIG-001 | DONE | DONE (session 15): scope tabs with pickers, inherited/override/effective, change, remove, history, restore; read-only where the permission is missing; exact money input. Evidence: admin-console.spec.ts journey 4 |
| T-CONFIG-003 | Remaining policies | DC-001 | P1 | T-CONFIG-001 | TODO | Payment method availability per market, cancellation and compensation, PIN enforcement (D-025), no-show review thresholds, settlement and remittance schedules, payout rules (T-DELIVERY-010); merchant-editable branch settings where explicitly permitted |
| T-CONFIG-004 | Scheduled (future-dated) policy changes | DC-001 | P2 | T-CONFIG-001 | TODO | Only for policies that need an effective date (financial); pricing rules already have valid_from |

## Phase 0 — Requirements & contracts

### T-REQ-001 Technical & business review of the plan
§ all · P0 · Pri P0 · Deps — · **Status: DONE**
- Desc: Review all 28 sections for errors, contradictions, gaps, risks.
- Acceptance: `docs/technical-review.md` lists findings with ID, section, severity, scenario, recommendation, alternatives, impact, approval flag; owner has read it.
- Evidence: Owner reviewed the review and approved D-001/002/003/013/014/016/017/018 (2026-11-24, recorded in docs/open-decisions.md).

### T-REQ-002 Decision register and approvals
§26 · P0 · Pri P0 · Deps T-REQ-001 · **Status: IN_PROGRESS**
- Desc: Record decisions D-001…D-026 with options and recommendation; collect approvals.
- Acceptance: each P1-priority decision APPROVED/REJECTED with date.
- Evidence: Approvals logged in docs/open-decisions.md (approval log). Open: D-003a, D-004…D-012, D-015, D-019…D-026, D-002b, D-017b, D-018a.

### T-REQ-003 Approve order / delivery / payment state machines
§10 · P0 · Pri P0 · Deps T-REQ-001 · **Status: BLOCKED**
- Desc: Finalise states/transitions and cancellation matrix.
- Acceptance: `docs/order-lifecycle.md`, `docs/delivery-lifecycle.md` marked APPROVED.
- Blockers: D-005, D-006, D-007, D-008, D-009.
- Evidence: Revised five-domain proposal in docs/order-lifecycle.md (session 2). Blockers: approval of D-005, D-006, D-007, D-008, D-009.

### T-REQ-004 ERD and table ownership per module
§9, §6.4 · P0 · Pri P0 · Deps — · **Status: IN_REVIEW**
- Acceptance: every planned table has an owning module and key constraints; `docs/database-erd.md`.
- Evidence: draft written; final shape depends on D-005/D-011/D-013.

### T-REQ-005 Commission, fee and settlement model
§14, §15.3 · P0 · Pri P0 · Deps — · **Status: BLOCKED**
- Acceptance: approved D-011, D-012, D-013 reflected in `docs/payments-and-settlements.md` and `docs/pricing-and-inventory.md`.
- Blockers: owner + accountant input.
- Evidence: D-013 ledger structure approved; custody postings proposed (docs/payments-and-settlements.md). Blockers: D-011, D-012, accountant review.

### T-REQ-006 Initial API contract index
§11 · P0 · Pri P0 · Deps T-REQ-001 · **Status: IN_REVIEW**
- Acceptance: `docs/api-contracts.md` lists every planned endpoint with auth, idempotency and status.
- Evidence: written; auth endpoints provisional pending D-002.

### T-REQ-007 Identity architecture decision
§20.1, §26 · P0 · Pri P0 · Deps — · **Status: DONE**
- Acceptance: D-002 APPROVED; ADR written.
- Blockers: owner decision D-002.
- Evidence: D-002 Option A approved; ADR-0006 written and implemented.

### T-REQ-008 AI/dev rule files and architecture doc
§27.1 · P0 · Pri P0 · Deps — · **Status: DONE**
- Acceptance: `AGENTS.md`, `CLAUDE.md`, `README.md`, `docs/architecture.md` exist and are consistent.
- Evidence: AGENTS.md, CLAUDE.md (imports AGENTS.md), README.md, docs/architecture.md written; README commands executed in session 1.

### T-INT-001 Payment provider research (Yemen)
§15.4, §26 · P0→P8 · Pri P1 · Deps D-004 · **Status: TODO**
- Desc: Contact wallet providers (e.g. ONE Cash, Cash Wallet, Shamil Money, Jaib, Floosak, Kuraimi) for merchant API docs, webhook signing, refunds, settlement reports, fees, account requirements.
- Acceptance: comparison matrix in `docs/integrations.md` with verified (not marketing) answers.
- Note: requires commercial outreach by the owner.

### T-INT-002 SMS provider pilot
§17, §26 · P0→P7 · Pri P1 · Deps — · **Status: TODO**
- Acceptance: measured delivery rate/latency per operator (Yemen Mobile, Sabafon, YOU) for ≥2 aggregators.

### T-INT-003 Maps provider evaluation in the launch city
§16.2 · P0→P6 · Pri P2 · Deps D-004 · **Status: TODO**
- Acceptance: geocoding/routing quality test on 30 real addresses; cost estimate.

---

## Phase 1 — Foundation

### T-FOUND-001 Monorepo skeleton and version pins
§7, §3.1 · P1 · Pri P0 · Deps — · **Status: DONE**
- Req: pnpm workspace; `packageManager` pinned; `.node-version`; `.editorconfig`; `.gitattributes` (LF); root scripts.
- Acceptance: `pnpm install --frozen-lockfile` succeeds on a clean clone.
- Evidence: `pnpm install --frozen-lockfile` exit 0 (after fixing a pnpm 12 lockfile quirk, see packages/api-spec/README.md); pins: packageManager pnpm@12.4.2, .node-version 24.22.3.

### T-FOUND-002 Shared TypeScript, ESLint, Prettier config
§3, §27.3 · P1 · Pri P0 · Deps 001 · **Status: DONE**
- Req: `strict`, `noUncheckedIndexedAccess`; ESLint flat config with `no-explicit-any` as error.
- Acceptance: `pnpm lint` and `pnpm typecheck` pass.
- Evidence: `pnpm lint` exit 0, `pnpm typecheck` exit 0, `pnpm format:check` clean. Follow-up: module-boundary lint rule when the 2nd business module lands.

### T-FOUND-003 NestJS API bootstrap
§3, §7 · P1 · Pri P0 · Deps 002 · **Status: DONE**
- Req: Nest 12 ESM; `/api/v1` prefix; graceful shutdown hooks; helmet; CORS allow-list from env; body limit.
- Acceptance: `pnpm --filter @dp/api dev` serves `/api/v1/health/live`.
- Evidence: Built `dist/main.js` served `/api/v1/health/ready` → 200 (manual smoke); e2e suite boots the real AppModule; from a fresh clone `pnpm dev` and `pnpm dev:worker` run side by side (API live 200, relay + consumer started).

### T-FOUND-004 Environment configuration validation
§24 P1 · P1 · Pri P0 · Deps 003 · **Status: DONE**
- Req: Zod schema; fail fast with readable error listing; no defaults for secrets in production.
- Acceptance: unit test for valid/invalid env; process exits non-zero on invalid config.
- Evidence: `src/config/env.spec.ts` (6 tests); `node dist/main.js` with invalid DATABASE_URL exits 1 with readable message; production container refused placeholder credentials.

### T-FOUND-005 Structured logging and request IDs
§3, §23.1 · P1 · Pri P0 · Deps 003 · **Status: DONE**
- Req: nestjs-pino; accept inbound `x-request-id` only if UUID; echo in response header; redact auth headers, cookies, `password`, `token`, `otp`.
- Acceptance: e2e asserts header propagation; redaction unit-tested.
- Evidence: e2e: request-id propagation + invalid id replaced; `redaction.spec.ts` proves tokens/passwords/OTP/card data are removed.

### T-FOUND-006 Response envelopes and error model
§11.2 · P1 · Pri P0 · Deps 005 · **Status: DONE**
- Req: global exception filter → `{success:false,error:{code,message,details},meta:{requestId}}`; success interceptor → `{success:true,data,meta}`; `DomainError` base with stable codes; validation errors → `VALIDATION_FAILED` 400 with details; unknown → `INTERNAL_ERROR` without stack in prod.
- Acceptance: e2e tests for 404, 400 validation, 500 mapping, success shape.
- Evidence: e2e: 404, VALIDATION_FAILED (nested field paths), MALFORMED_JSON, PAYLOAD_TOO_LARGE, domain 409, INTERNAL_ERROR without leak, success envelope; `error-mapping.spec.ts`.

### T-FOUND-007 OpenAPI generation and export
§11.4 · P1 · Pri P0 · Deps 006 · **Status: DONE**
- Req: Swagger at `/api/docs` (non-prod only); envelope-aware schema helpers; `pnpm openapi:export` writes `packages/api-spec/openapi.json` without DB/Redis.
- Acceptance: export runs in CI; spec validates; contains health endpoints.
- Evidence: `pnpm openapi:lint` (Redocly 2.83, redocly.yaml) → valid, 2 warnings (health probes have no 4xx); security declared: root bearer + explicit `security: []` on exactly the 7 @Public routes; lint step added to CI.

### T-FOUND-008 Prisma, PostgreSQL/PostGIS and base migration
§9, §22.4 · P1 · Pri P0 · Deps 003 · **Status: DONE**
- Req: Prisma 7.10.1 with `@prisma/adapter-pg`; `prisma.config.ts`; initial migration: extensions, `outbox_messages`, `idempotency_records`, `processed_messages`, `audit_logs` (+ immutability trigger); migration policy documented.
- Acceptance: `pnpm db:migrate` on empty DB; integration test proves audit log UPDATE/DELETE are rejected.
- Evidence: Migration `20261124173311_platform_foundation` applied to dev + test DBs; integration test proves audit UPDATE/DELETE/TRUNCATE rejected and retention purge allowed.

### T-FOUND-009 Worker process, BullMQ and outbox relay (D-001)
§13 · P1 · Pri P0 · Deps 008 · **Status: DONE**
- Req: `worker.main.ts` application context (no HTTP); relay claims batches with `FOR UPDATE SKIP LOCKED`, enqueues with `jobId = outbox.id`, marks dispatched; backoff on failure; `processed_messages` for consumer idempotency; graceful shutdown.
- Acceptance: integration tests (real PG + Redis): row published once; two concurrent relays never claim the same row; failed publish is retried.
- Evidence: `test/integration/outbox.int-spec.ts` (6 tests: rollback, exactly-once publish, re-publish dedupe, 3 concurrent relays × 120 rows, backoff→FAILED, lease recovery); manual smoke: row inserted via psql → DISPATCHED and consumed by running worker.

### T-FOUND-010 Health and readiness endpoints
§22.5 · P1 · Pri P0 · Deps 008 · **Status: DONE**
- Req: `/health/live` (process), `/health/ready` (DB + Redis ping); readiness returns 503 when a dependency is down.
- Acceptance: e2e for live; integration for ready.
- Evidence: `readiness.int-spec.ts`: 200 with real PG+Redis, 503 SERVICE_UNAVAILABLE with details when Redis down; container with bad creds → 503.

### T-FOUND-011 Docker Compose for local development
§22.3 · P1 · Pri P0 · Deps — · **Status: DONE**
- Req: pinned images: PostGIS, Redis (AOF, `noeviction`, password); ports bound to `127.0.0.1`; named volumes; separate test database init.
- Acceptance: `pnpm infra:up` → all healthchecks healthy.
- Evidence: Scope corrected (session 3): MinIO moves to T-CATALOG-003 and Mailpit to T-NOTIFY-004, where they are first needed. Verified: postgres + redis healthy on 127.0.0.1; test DB and restricted runtime role created by init script (ADR-0007).

### T-FOUND-012 Production Dockerfile
§22.5 · P1 · Pri P1 · Deps 003 · **Status: DONE**
- Req: multi-stage, pinned base, non-root user, prod deps only, same image runs API or worker by command.
- Acceptance: `docker build` succeeds; container runs as non-root and serves `/health/live`.
- Evidence: Session 3: rebuilt with identity module; ran NODE_ENV=production with generated secrets → API and worker healthy, readiness 200, register/login OK, Swagger 404, migrate target applied all 5 migrations. Dockerfile fixed to copy every lockfile importer. Session 9: runtime image **908 MB → 448 MB** (base node:24.22.3-bookworm-slim is 333 MB; app layer ~575 → ~115 MB). A prune stage (`apps/api/scripts/prune-runtime-deps.mjs`) keeps only packages reachable from production dependencies without following `@prisma/client`'s optional peers `prisma`/`typescript` (removed 125 packages, 223 MB: Prisma CLI, Studio, React, pglite, engines, effect, TypeScript), drops non-PostgreSQL Prisma query compilers (52 MB) and type declarations/source maps/markdown (44 MB). Verified in NODE_ENV=production with fresh secrets, a temporary least-privilege DB role and a throwaway Redis: uid 1000; API healthy, readiness 200, Swagger 404; register, argon2 login, JWT, `/me`, Prisma write (address), 403 on a geo route; worker healthy, relay dispatched the pending outbox events, OTP send fails as designed (D-019); zero error-level logs. The `migrate` target (unpruned) ran `prisma migrate status`: 9 migrations, up to date.

### T-FOUND-013 CI pipeline
§21.3, §22 · P1 · Pri P0 · Deps 014 · **Status: DONE**
- Req: GitHub Actions: install (frozen), lint, typecheck, unit, migrate + integration/e2e against service containers, build, OpenAPI export diff, `pnpm audit --prod` (non-blocking initially), Docker build.
- Acceptance: workflow file validated; green on first push (cannot be verified until a remote exists).
- Evidence: **Green on the first push** (2026-11-25, private repo MustafaElshaibi/delivery-platform, [run 45509529941](https://github.com/MustafaElshaibi/delivery-platform/actions/runs/45509529941)): backend job 2m54s (lint, format, typecheck, unit 51, migrations on a fresh PostGIS DB, e2e 13, integration 68, build, admin-web Vitest, Playwright 3, OpenAPI drift + lint) and Docker image job 1m20s. The report-only audit flagged 1 high advisory (effect ≤3.22.0 via @prisma/config, GHSA-7589-6fvf-x4pw), recorded in PROGRESS.

### T-FOUND-014 Test harness
§21 · P1 · Pri P0 · Deps 003 · **Status: DONE**
- Req: Jest 30 + ts-jest ESM; separate `test:unit`, `test:e2e`, `test:integration`; integration uses real PostgreSQL test DB + Redis; no mocks of PG.
- Acceptance: all suites run locally with documented commands.
- Evidence: Unit 30, e2e 13, integration 34 green (2026-11-24, session 3); integration 5× consecutive runs green and exiting in 16–20 s after fixing shutdown-hook ordering; advisory lock blocks concurrent runs; JSON report in apps/api/test-results/.

### T-FOUND-015 Seed framework
§22.4 · P1 · Pri P1 · Deps 008 · **Status: DONE**
- Req: idempotent `pnpm db:seed` for dev reference data only; no production seeds of business values.
- Acceptance: running seed twice is a no-op.
- Evidence: `pnpm db:seed` run twice → no-op both times (no seed data approved yet).

### T-FOUND-016 Idempotency service (storage + semantics)
§11.1, TR-A21 · P1 · Pri P0 · Deps 008 · **Status: DONE**
- Req: service implementing scope/hash/in-progress/replay rules on `idempotency_records`; HTTP interceptor wired once auth exists (T-ORDER-002).
- Acceptance: integration tests: replay, hash mismatch 422, concurrent same key → one winner.
- Evidence: Fenced lease tokens; `execute()` commits completion in the business transaction; stale owner rolls back (platform-data.int-spec.ts). HTTP interceptor wiring is part of T-ORDER-002.

### T-FOUND-017 TypeScript API client package
§11.4 · P1 · Pri P1 · Deps 007 · **Status: DONE**
- Req: `packages/api-client-ts` generated from `openapi.json`; regeneration script; CI check for drift.
- Acceptance: package builds; typed call to health endpoint compiles.
- Evidence: `packages/api-client-ts` (@dp/api-client): openapi-typescript 7.13 types + openapi-fetch 0.17 client with bearer/request-id middleware; `pnpm --filter @dp/api-client build` OK; compile-time contract check (src/contract.typecheck.ts). Note: openapi-typescript peer-declares TS ^5; generation verified working on TS 6.0.3.

### T-FOUND-018 Dart API client generation
§11.4 · P1 · Pri P1 · Deps 007, Flutter SDK · **Status: DONE**
- Req: Dart client generated from `openapi.json`; regeneration command; CI fails when the apps no longer match the contract.
- Acceptance: the client generates and analyses clean; a typed call compiles and decodes.
- Evidence (session 18): `packages/api-client-dart` (`dp_api_client`) generated by swagger_parser 2.3.0 (Dio methods, plain codecs, no build_runner, unknown enum values preserved; ADR-0013): 597 files, `dart analyze --fatal-infos` clean; money stays `String`. Not committed (like the TS client); `pnpm mobile:generate`. The CI `mobile` job regenerates from the committed contract, then analyses and tests. `packages/mobile-core/test/contract_test.dart` (5 tests: login and refresh shapes, an unknown enum value decodes as Unknown, profile permissions, a courier's null offer and delivery, Idempotency-Key on order placement). The spike found 3 admin policy operations skipped for an untyped `subjectId` query parameter; now typed.

### T-FOUND-019 Rate limiting infrastructure
§20.3 · P1 · Pri P1 · Deps 003 · **Status: DONE**
- Req: `@nestjs/throttler` with Redis storage; global default; per-route overrides for auth/OTP later.
- Acceptance: e2e shows 429 envelope after limit.
- Evidence: In-house Redis guard (platform/rate-limit/rate-limit.ts). Global + auth bucket with a 5-min block; fail-open without delay (skip when not connected, 150 ms cap). Tests: 429 + Retry-After; with Redis unreachable, register/me/login succeed in < 1.5 s. CGNAT/proxy caveat: risk R-16.

### T-FOUND-020 Security baseline (headers, CORS, limits)
§20.3 · P1 · Pri P0 · Deps 003 · **Status: DONE**
- Req: helmet, CORS allow-list from env, JSON body limit, trust-proxy config, `x-powered-by` off.
- Acceptance: e2e asserts headers and CORS behaviour.
- Evidence: e2e: helmet headers present, x-powered-by absent, CORS allow-list honoured and foreign origin refused, 100 kB body limit.

---

## Phase 2 — Identity & access (D-002, D-017 approved)

| ID | Title | § | Pri | Deps | Status | Acceptance (summary) |
|---|---|---|---|---|---|---|
| T-AUTH-001 | Users, sessions, OTP schema | §8.1, §9.1 | P0 | T-FOUND-008, D-002 | DONE | Migrations identity_core + identity_mfa_guards: E.164/lower-case CHECKs, unique phone/email, sessions, hashed refresh tokens, challenges, recovery codes |
| T-AUTH-002 | Register / login / refresh / logout | §11.3 | P0 | 001 | DONE | identity.int-spec: register/login/refresh rotation/reuse→family revoked/concurrent refresh ≤1 winner/logout; generic errors + dummy-hash timing |
| T-AUTH-003 | Phone verification OTP (dev provider) | §17, §20.1 | P0 | 001, D-002b | DONE | Worker generates code, stores HMAC only; dev provider refused in prod; TTL 10 min, 5 attempts, 60 s cooldown, 5/h — all in PostgreSQL (int-spec) |
| T-AUTH-004 | RBAC roles, permissions, guards | §5.2 | P0 | 001, D-017 | DONE | Permission constants + PermissionsGuard; platform roles; customer→admin 403, OPS→SUPER_ADMIN grant 403 (int-spec). Merchant scoping: T-AUTH-006 |
| T-AUTH-005 | Suspension & session revocation enforcement | §8.1, TR-A03 | P0 | 002 | DONE | No auth cache: suspended/revoked token rejected on the next request (int-spec). Socket disconnection consumer = T-RT-001 |
| T-AUTH-006 | Merchant membership & ownership policies | §5.2 | P0 | 004, T-MERCHANT-001 | DONE | DONE (session 10): MembershipAccess checks membership, branch scope, merchant status and capability on every request; 404 outside scope (cross-merchant and cross-branch tests), 403 without capability. Evidence: merchants.int-spec.ts (6 tests, real API + PG), merchant-rules.spec.ts (8 unit tests) |
| T-AUTH-007 | Audit log service for sensitive actions | §20.5 | P0 | T-FOUND-008 | DONE | AuditLogService used by all identity mutations; immutability proven (platform-data.int-spec); PII masked |
| T-AUTH-008 | `/me` profile and sessions endpoints | §11.3 | P1 | 002 | DONE | GET/PATCH /me, GET /me/sessions, DELETE /me/sessions/:id (own only → others 404) |
| T-AUTH-009 | Admin user management (suspend, roles) | §5.1 | P1 | 004, 007 | DONE | POST /admin/staff, GET /admin/users/:id (view audited), suspend/activate, grant/revoke roles; self-change and last-SUPER_ADMIN rules |
| T-AUTH-010 | Web BFF session + socket ticket | §18.4, TR-A20 | P0 | 002 | DONE | admin-web BFF: AES-256-GCM sealed HttpOnly SameSite=Strict (__Host-, Secure in prod) session cookie, Start CSRF middleware on non-GET, single-flight refresh; Playwright: cookie flags, not readable by JS, cross-site POST → 403. Socket ticket moved to T-RT-001 |
| T-USER-001 | Addresses CRUD | §5.1 | P0 | 001 | DONE | customers module: GET/POST/PATCH/DELETE /me/addresses, POST /:id/default; owner-only (others → 404); soft delete; one default (partial unique index + advisory lock); limit 20 under concurrency; pin validation (range, not 0,0); E.164 contact phone; AddressQueries.snapshotFor for ordering (TR-A11). addresses.int-spec: 7 tests |
| T-SEC-001 | Authorization test suite | §21.2 #6-7 | P0 | 004–006 | IN_PROGRESS | Identity routes covered (cross-role, escalation, suspension) + admin-web BFF (session only via sealed cookie, CSRF). Cross-customer/cross-merchant resource tests follow each resource module |
| T-AUTH-011 | Password reset and change | §20.1, D-002 | P0 | 002, 003 | DONE | Reset: no enumeration, OTP, all sessions revoked, lockout cleared; change: current password, other sessions revoked (int-spec) |
| T-AUTH-012 | Phone/email verification and change | D-002 | P0 | 003 | DONE | Change needs password + code to NEW identifier; other sessions revoked; uniqueness race → 409 |
| T-AUTH-013 | Admin MFA: TOTP + recovery codes | D-002 | P0 | 002 | DONE | Encrypted secrets, replay blocked, staff held in ENROLLMENT_REQUIRED; MFA failures count toward the account lockout across sessions (int-spec: 2 logins × 3 wrong codes → locked) |
| T-AUTH-014 | First admin provisioning + staff creation | D-002, D-017 | P0 | 009 | DONE | `admin:bootstrap` (password from env, refuses if a SUPER_ADMIN exists, audited) verified on dev DB; POST /admin/staff |
| T-AUTH-015 | Signing keys and rotation | D-002 | P0 | 002 | DONE | Ed25519 kid-based keys, previous public keys accepted, `secrets:generate`; procedure in ADR-0006 |
| T-AUTH-016 | Production SMS/email OTP providers | §17, D-019 | P0 | 003 | TODO | Real provider behind OtpSender; evaluate ≥2 SMS providers across Yemeni operators (D-019 strategy approved, vendor deferred); disabled provider must not retry endlessly. D-019 approved (session 15): Twilio, Vonage, httpSMS and WhatsApp authentication templates behind a provider registry (T-NOTIFY-007); production activation only after real delivery tests on Yemeni networks |
| T-AUTH-017 | Session defaults per client (D-002c) | D-002c | P0 | T-AUTH-002 | DONE | DONE (session 10): SESSION_COURIER_MOBILE_* (30 d/7 d) separate from customer mobile (90 d/30 d); merchant web 7 d/12 h; admin 12 h/30 min; env.spec asserts the defaults |
| T-AUTH-018 | Step-up authentication for sensitive operations | D-002c | P0 | T-AUTH-012 | TODO | Recent authentication + MFA required for privileged financial actions (refunds, payouts, manual ledger corrections) and merchant owners' member/payout actions; configurable freshness window |
| T-AUTH-019 | Invitation acceptance for existing accounts without a membership | D-022 | P1 | T-WEB-001 | TODO | An account that already exists (customer, courier or staff email) but has no merchant membership gets INVITATION_REQUIRES_SIGN_IN and cannot sign in to merchant web (no MERCHANT role). Needs a decision: verified-email acceptance flow or sign-in with another client; until then platform support handles it. D-022 approved (session 15): standalone acceptance page without existing membership; authentication plus verified ownership of the invited email; hashed single-use revocable tokens bound to recipient, merchant, branch scope and role; default validity 24 h (`merchant.invitation` policy, done); re-check inviter, merchant status and scope at acceptance; membership and consumption in one transaction; never merge accounts on an unverified email |
| T-AUTH-020 | Recent authentication (step-up) for sensitive admin changes | DC-001, DC-002 | P1 | T-AUTH-010 | TODO | Financial policies, provider credentials and role grants require a fresh MFA check; not implemented yet (recorded gap, ADR-0012) |
| T-AUTH-021 | Application-scoped sessions | DC-002 | P0 | T-AUTH-010 | DONE | DONE (session 15): a session's permissions are the account's roles limited to its application (CUSTOMER_APP: addresses and orders; COURIER_APP: courier work; MERCHANT_WEB: portal; ADMIN_WEB: staff permissions only); the application is bound at sign-in and kept by refresh; `GET /me` shows the session's permissions. Evidence: couriers.int-spec.ts (a courier's customer-app session gets 403 on courier routes and its courier-app session 403 on the cart), identity-domain.spec.ts |
| T-SEC-005 | Bounded auth rate limiting when Redis is down | §20, TR-B10 | P0 | T-AUTH-008 | DONE | DONE (session 10): auth buckets fall back to a bounded in-process limiter when Redis is down (general traffic stays fail-open); per-identifier (hashed) auth bucket next to per-IP. Evidence: rate-limit.spec.ts (6 tests) incl. Redis-down guard tests; identity integration suite green |

## Phase 3 — Merchants, stores & catalog

| ID | Title | § | Pri | Deps | Status | Acceptance (summary) |
|---|---|---|---|---|---|---|
| T-GEO-001 | Cities & service areas (PostGIS) | §8.2, §9.3 | P0 | Phase 2, D-004 | DONE | DONE (session 8, ADR-0010): PostGIS in `extensions` schema; cities (IANA tz, DB-checked) and service areas (geography MultiPolygon, GiST, validity CHECK); admin API /admin/geo/* (geo.manage, audited); ServiceAreaQueries.findAreaFor (smallest active area in active city). Evidence: 7 unit tests (geo-rules.spec.ts), 7 integration tests (geo.int-spec.ts): point-in-polygon, swapped lat/lng not covered, inactive area/city excluded, overlap → smallest, bowtie 400 + DB CHECK, GiST used. Launch city data is entered through the API once D-004 is decided (no seed) |
| T-GEO-005 | Country and administrative-region hierarchy | D-004 | P1 | T-GEO-001 | DONE | country → region → city → service area/zone; country metadata (ISO codes, phone prefix, address rules, languages); markets stay separate; nothing active without valid configuration. Session 17: `countries` (ISO reference data seeded INACTIVE, dial code, language) and `regions`; markets have a country and cities a region (required for new rows; set once for older ones); database triggers keep a city's region in its market's country; top-down activation (country → region → city; market needs an active country); GCC currencies with ISO 4217 minor units (BHD, KWD, OMR = 3); admin Geography page manages countries and regions and picks them for markets and cities. Evidence: geo.int-spec.ts (hierarchy test), admin-console.spec.ts journey 3. Market activation readiness (session 17): ACTIVE needs an active country, a market courier cash limit and current market delivery-fee and commission rules (409 `MARKET_NOT_READY` with the missing items; `GET /admin/geo/markets/:id/readiness`); the checks come from the configuration module through geo's `MarketReadiness` registry and fail closed without it. Evidence: geo.int-spec.ts (refused, checklist, configured, activated), admin-console.spec.ts journey 3 (Operations sees the refusal). Per-country phone and address rules moved to T-GEO-009 |
| T-GEO-006 | Deterministic market resolution and market isolation | DC-003 | P0 | T-GEO-001 | DONE | Replaces "every city covering the point": resolve country, market, city and zone; ambiguity across incompatible markets needs explicit resolution; same eligibility at browse, cart, quote, order, dispatch, assignment, payment, settlement. DONE (session 16): `ServiceAreaQueries.marketsAt` (active markets only); `GET /stores` shows one market's branches that can deliver, 409 `MARKET_AMBIGUOUS` without `marketId` where markets overlap; public `GET /coverage`; inactive markets hidden in browse and store pages; checkout keeps the branch's own coverage and market (order, payment and delivery snapshots); admin `crossMarketOverlaps` warning. Dispatch and assignment were already same-market. Evidence: market-isolation.int-spec.ts (6), browse.int-spec.ts |
| T-GEO-007 | Aden launch configuration | D-004 | P1 | T-GEO-005 | DONE | Development/staging seed for Aden (YER market, city, zones, fixture policies); production values entered by Operations and Finance in the dashboard, never in migrations. DONE (session 17): `pnpm db:seed` prepares Yemen, the Aden region, the `aden-yer` market (YER), fixture default pricing and a fixture cash limit (marked fixtures), the `aden` city and a development zone, then activates the market; idempotent piece by piece (new policy revision only when the value differs), refuses production (staging only with SEED_ALLOW_STAGING=true), no accounts. Evidence: seed.int-spec.ts (refuses production, idempotent and activation-ready, a branch in Aden takes a priced cash quote in the Aden market) |
| T-GEO-008 | Branch delivery zones | DC-003, D-020 | P2 | T-GEO-006 | TODO | A branch may serve only part of its city (zones or a maximum distance); today it serves every active area of its city. Zone-based fees and payouts may reuse the zones |
| T-GEO-009 | Per-country identity and address rules | D-004 | P2 | T-GEO-005 | TODO | Phone parsing per country (today `DEFAULT_PHONE_REGION`), address fields and validation per country, languages offered per market |
| T-MARKET-001 | Markets (settlement regimes) and market identity on financial rows | D-004 | P0 | T-GEO-001, T-LEDGER-001 | DONE | DONE (session 10, ADR-0011): currencies + markets (cash rounding), cities.market_id, ledger accounts/transactions carry market; DB triggers: account currency = market currency, no transaction mixes markets; NOT VALID required-market checks. Admin API + admin-web market management. Evidence: ledger.int-spec (17) and geo.int-spec (9) incl. raw-SQL bypass; Playwright journey 3 creates a market |
| T-MERCHANT-001 | Merchant organisations & branches (admin) | §8.2 | P0 | T-AUTH-004, T-MARKET-001 | DONE | DONE (session 10, ADR-0011): admin API for merchant orgs (PENDING_REVIEW/ACTIVE/SUSPENDED/REJECTED transitions, audited) and branches (city must be in merchant market: service + DB trigger; D-010 inventory defaults). Evidence: merchants.int-spec.ts (6 tests, real API + PG), merchant-rules.spec.ts (8 unit tests). Admin-web screens: T-WEB-006 |
| T-MERCHANT-002 | Store hours, closures, busy mode, open-status | §8.2 | P0 | 001 | DONE | DONE (session 10): weekly hours (overnight, overlap validation), temporary closures, busy mode, merchant pause/open, admin suspension; openNow computed in the city time zone (Asia/Aden unit tests). Evidence: merchants.int-spec.ts (6 tests, real API + PG), merchant-rules.spec.ts (8 unit tests) |
| T-MERCHANT-003 | Store delivery settings & prep time | §2.3 | P0 | 001 | DONE | DONE (session 10): delivery mode + inventory mode admin-only; prep time, minimum order (minor-unit string) by merchant. Evidence: merchants.int-spec.ts (6 tests, real API + PG), merchant-rules.spec.ts (8 unit tests) |
| T-MERCHANT-004 | Merchant invitations & member management | D-022 | P0 | 001, T-AUTH-006 | DONE | DONE (session 10): one-time hashed invitations (single use under concurrency, expiry, re-invite revokes, email-bound), owner/staff invites, member removal with last-owner rule; derived MERCHANT role revoked with merchant-web sessions when the last membership ends. Evidence: merchants.int-spec.ts (6 tests, real API + PG), merchant-rules.spec.ts (8 unit tests) |
| T-MERCHANT-005 | Merchant verification documents (private object storage) | D-022 | P1 | 001 | BLOCKED | Needs S3-compatible storage configuration (D-026 deferred; dev: local MinIO) |
| T-CATALOG-001 | Categories & products CRUD | §8.3 | P0 | T-AUTH-006, T-MERCHANT-001 | DONE | DONE (session 10): categories and products per branch via merchant portal; membership/branch/capability enforced (cross-merchant 404, staff 403); soft delete; product category must be in the same branch (composite FK). Evidence: catalog-inventory.int-spec.ts (4 tests, real API + PG) |
| T-CATALOG-002 | Variants & option groups | §8.3 | P0 | 001 | DONE | DONE (session 10): variants and option groups created with the product; minSelect/maxSelect and unique names validated on the server; availability switches for product/variant/option. Evidence: catalog-inventory.int-spec.ts (4 tests, real API + PG) |
| T-CATALOG-003 | Product images (S3 presigned) | §20.3 | P1 | 001, object storage | BLOCKED | Type/size validated; private bucket; presigned upload. Needs S3-compatible storage (dev MinIO) |
| T-CATALOG-004 | Public browse APIs | §11.3 | P0 | T-GEO-001, T-MERCHANT-002 | DONE | Only open, active stores in area; pagination. DONE (session 12): public `GET /stores?lat&lng&type&q` (branches of every active city whose active service area covers the point; merchant and branch ACTIVE; open-now; first 100 by name, cursor paging later), `GET /stores/:id`, `GET /categories?storeId`, `GET /stores/:id/products?categoryId&q`, `GET /products/:id`; only active categories and active, available products; no stock quantities or internal settings. Catalog public contract `CatalogQueries.priceLines` validates variants, option limits, duplicates, availability and branch ownership. Evidence: browse.int-spec.ts (4) |
| T-INVENTORY-001 | Inventory items, movements, availability-only mode | §8.4 | P0 | 001 | DONE | DONE (session 10): AVAILABILITY_ONLY (flags only, no stock rows) and TRACKED (one item per sellable unit); manual counts with reason, never below reserved; append-only movements (REVOKE + trigger). Mode switch via PATCH /admin/stores/:id/inventory-mode creates stock rows for every existing unit and is refused with active reservations (409 INVENTORY_MODE_LOCKED); product creation and mode switch share a per-branch lock. Evidence: catalog-inventory.int-spec.ts (4 tests, real API + PG) |
| T-INVENTORY-002 | Reservation primitives + concurrency | §14.3 | P0 | 001 | DONE | DONE (session 10): reserve (deterministic order, conditional update), release, partial release (D-015), commit, write-off, clearDeadline (D-010); 8 concurrent reservations of the last unit → exactly 1. Evidence: catalog-inventory.int-spec.ts (4 tests, real API + PG). Expiry sweeper joins the order lifecycle and arrives with T-ORDER-006 |

## Phase 4 — Cart, pricing & orders

| ID | Title | § | Pri | Deps | Status | Acceptance (summary) |
|---|---|---|---|---|---|---|
| T-PRICING-001 | Money value object & allocation | §9.3 | P0 | – | DONE | D-003a approved: bigint, half-up, largest remainder with deterministic ties, 10^15 cap, currency+market mismatch errors; worked examples in docs/pricing-and-inventory.md as tests. DONE (session 12): `pricing/domain/money.ts` — `Money` (bigint, currency + market, 0…10^15), `CURRENCY_MISMATCH` / `MARKET_MISMATCH` / `MONEY_OUT_OF_RANGE` / `MONEY_NEGATIVE`, half-up bps percentage, largest-remainder allocation (earlier-line ties; all-zero weights refused), half-up cash rounding with a signed adjustment. Evidence: money.spec.ts (12 tests: every worked example + 500-case sum property) |
| T-CART-001 | Cart CRUD (single store) | §8.5 | P0 | Phase 3 | DONE | Store switch requires explicit clear. DONE (session 12): `carts` (one per customer, one branch) and `cart_items` (selection only, no prices); 409 CART_STORE_MISMATCH unless `replaceCart`; identical selections merge (≤ 1000); ≤ 50 lines; items validated against the live catalog; GET shows current catalog data per item and flags unavailable ones; new customer permission `orders.own`. Evidence: cart-quote.int-spec.ts |
| T-PRICING-002 | Quote engine | §14.1–14.2 | P0 | 001 | DONE | Server totals only; quote TTL 5 min (D-006); cash rounding line (D-003a). DONE (session 12): `POST /checkout/quote` re-validates branch (active, open, not busy), market, coverage (active area of the branch city), catalog, tracked stock, versioned rules; computes every component with `computeQuote` (D-003a example reproduced: 309950 → 310000, commission 36743); stores `price_quotes` (rule ids/versions, market, area, cart hash; formula and range CHECKs; immutable) valid QUOTE_TTL_MINUTES (default 5, D-006, database clock); cash only (`PAYMENT_METHOD_UNAVAILABLE` for ONLINE, D-018a deferred); `QuoteService.confirm` re-prices for order creation (QUOTE_CHANGED on any difference or expiry). Discounts 0 (no discount model yet), service fee 0, tax 0. Evidence: quote.spec.ts (6), cart-quote.int-spec.ts (5) |
| T-PRICING-003 | Delivery fee & commission rules (versioned) | §14.1 | P0 | 001 | DONE | Versioned rules with scope precedence branch > merchant > service area > city > market; no fallback to fixtures in production (D-011). DONE (session 12): `pricing_rules` (delivery fee) and `commission_rules` (PERCENTAGE bps | FIXED), versioned per (scope, scopeId) under an advisory lock; resolution STORE > MERCHANT > SERVICE_AREA > CITY > MARKET, newest valid version, else PRICING_NOT_CONFIGURED; values immutable by trigger (only valid_until set once); fixtures refused at creation and skipped at resolution in production; admin API `/admin/pricing/*` with new permission `pricing.manage` (FINANCE, SUPER_ADMIN). Evidence: rule-selection.spec.ts (7), pricing.int-spec.ts (7: permissions, precedence + retire fallback + future version, commission validation + DB CHECK, trigger immutability, scope/amount validation, 6 concurrent versions, production fixture refusal) |
| T-ORDER-001 | Order state machine (domain) | §10.1 | P0 | – | DONE | Approved D-005 states; exhaustive transition unit tests; customer-status precedence table. DONE (session 12): `ordering/domain/order-state.ts` — transitions per actor (D-005, D-007), 409 ORDER_STATE_CONFLICT vs 403 ORDER_ACTION_NOT_ALLOWED, REASON_REQUIRED for terminal moves, `customerStatusOf` first-match precedence. Evidence: order-state.spec.ts (26 tests incl. the full 10×10×5 matrix and every precedence row) |
| T-ORDER-002 | Create order (idempotent, snapshots, reservation, outbox) | §10.4, §10.6 | P0 | 001, T-PRICING-002, T-INVENTORY-002, T-FOUND-016 | DONE | §21.2 #1, #2; address snapshot. DONE (session 12): `POST /orders` (Idempotency-Key) in ONE transaction with the idempotency record: verified phone, D-021 limit under a per-customer advisory lock, cart + address re-read, `QuoteService.confirm` (QUOTE_CHANGED → fresh quote issued after rollback, id in `details`; same key works with the new quote), immutable snapshot (address with account-phone fallback, lines, options, every component, rule ids/versions, market, area, delivery and inventory mode), TRACKED reservation (no deadline for cash), cash obligation, history row, cart cleared, `order.placed` outbox event; grocery requires `missingItemsPolicy` (D-015). Evidence: orders.int-spec.ts (6: end-to-end snapshot/event/cart, replay + key reuse + missing key, QUOTE_CHANGED recovery, D-021 incl. 2 parallel requests, last grocery unit to exactly one of 2 parallel orders, DB guards) |
| T-PAY-CASH-001 | Cash payment obligation created with each cash order | §10.4, §15.3 | P0 | T-PRICING-001 | DONE | `payments` row EXPECTED (amount = grand total, currency) in the order transaction; moved here from Phase 8 (session 2). DONE (session 12): `payments` module; EXPECTED obligation = rounded payable in the order transaction; state sets per method (CHECK), one live obligation per order (partial unique), cash states only move forward from EXPECTED (trigger), `voidCash` for terminal orders. Evidence: orders.int-spec.ts |
| T-ORDER-003 | Customer order read APIs | §11.3 | P0 | 002 | DONE | Owner-only (§21.2 #6). DONE (session 12): `GET /orders`, `GET /orders/:id`, `GET /orders/:id/status-history`, `GET /checkout/quotes/:id` — own only (404 otherwise); server-computed `customerStatus`. Evidence: orders.int-spec.ts |
| T-ORDER-004 | Status history (immutable) | §8.6 | P0 | 001 | DONE | Trigger blocks UPDATE/DELETE. DONE (session 12): `order_status_history` append-only (trigger + REVOKE); orders never deleted, snapshot columns immutable, only D-005 transitions, version +1 per transition, acceptance only before and expiry only after the deadline — all enforced by an `orders_guard` trigger. Evidence: orders.int-spec.ts (raw SQL attempts refused) |
| T-ORDER-005 | Cancellation policy | §10.1 | P0 | 001 | IN_PROGRESS | D-007 matrix tests incl. inventory release/write-off choice (§21.2 #11). Session 12: customer cancel (`POST /orders/:id/cancel`, Idempotency-Key; free in AWAITING_PAYMENT/PLACED, 403 afterwards), merchant reject with a reason code, system expiry — each releases reservations and voids the cash obligation in the same transaction, records history and an outbox event. Remaining: support/admin cancellation after acceptance with the explicit release/write-off choice (needs the admin order tools, §21.2 #11); it must also cancel the delivery in the same transaction (withdraw offers, end the assignment, refuse after pickup). Evidence: order-lifecycle.int-spec.ts |
| T-ORDER-006 | Acceptance timeout & expiry | TR-A06 | P0 | 001 | DONE | Deadline snapshotted at PLACED; delayed job + 30 s sweeper; accept vs expiry race test (D-006). DONE (session 12): deadlines snapshotted at PLACED (accept 8 min, reminder 3 min, configurable); `OrderLifecycle` locks the order row and compares with the database clock; `order.placed` schedules a delayed BullMQ job (jobId `expire-<order>`), the worker sweeper (ORDER_SWEEP_INTERVAL_SECONDS, 30 s) expires anything overdue; late accept → 409 ACCEPTANCE_DEADLINE_PASSED and the DB trigger refuses it too. Reminder *delivery* waits for notifications (T-NOTIFY-001). Evidence: order-lifecycle.int-spec.ts (expiry + idempotent re-run, deadline not reached, accept/expiry race over 8 timings with exactly one winner, scheduler jobId de-duplication); worker boots with the ordering module |
| T-ORDER-009 | Cash-order abuse limits | D-021 | P0 | T-ORDER-002 | IN_PROGRESS | Verified phone required; 1/2 active cash orders (new/established), no-show review after 2 in 30 days; atomic under concurrency. Session 12: verified phone (403 PHONE_NOT_VERIFIED) and active cash orders new/established (1/2, configurable; "established" threshold CASH_ESTABLISHED_MIN_COMPLETED_ORDERS is configuration pending D-021 detail) enforced under a per-customer advisory lock, tested with parallel requests. Remaining: no-show review after 2 customer-caused no-shows in 30 days (needs Phase 6 delivery outcomes). Session 13: incidents now record the responsible party, so the no-show review (2 customer-caused no-shows in 30 days → manual review with a way to lift it) can be built next. Session 15: limits are the `customer.cash_orders` policy (market scope; defaults 1 / 2, established after **5 completed orders** (D-021 approved) and an optional minimum account age); only COMPLETED orders count; still atomic under the per-customer lock. Evidence: policies.int-spec.ts (Operations raises the market limit, effective at once). Remaining: no-show review (thresholds become a policy), fraud and unresolved-obligation conditions |
| T-SEC-002 | Concurrency test suite (inventory, idempotency) | §21.2 | P0 | 002 | DONE | Parallel tests against real PG. Session 12: parallel tests against real PostgreSQL for the last stock unit (exactly one order), duplicate order submissions (idempotency replay), concurrent cash orders (D-021 lock), concurrent pricing-rule versions, reservations (8 concurrent → 1). Remaining: accept vs expiry race (T-ORDER-006). DONE (session 12): accept vs expiry race added — exactly one transition out of PLACED with matching payment effects across 8 timings |

## Phase 5 — Merchant operations

| ID | Title | § | Pri | Deps | Status | Acceptance (summary) |
|---|---|---|---|---|---|---|
| T-ORDER-007 | Merchant order queue & transitions | §11.3 | P0 | Phase 4 | DONE | 409 on invalid transitions. Session 12 (API): `GET /merchant/orders?storeId&status`, `POST /merchant/orders/:id/accept. DONE (session 13): `GET /merchant/orders/:id` detail added (items, options, notes, totals, payment, history; no customer address or phone, D-023), list and detail carry `secondsToAccept` by the database clock and `itemCount` = units. Live updates remain with T-RT-001/T-WEB-002 |
| T-ORDER-008 | Partial availability before accept | TR-A18 | P1 | T-ORDER-007 | BLOCKED | D-015: remove/ask/cancel preference; revisions + amendments with deadline; never raises the confirmed total |
| T-RT-001 | Socket.IO gateway, auth, rooms | §12 | P0 | T-AUTH-010 | DONE | DONE (session 24, ADR-0014): Socket.IO gateway in the API at `/api/v1/socket` with the Redis adapter; auth in middleware before accept (mobile `auth.token`, web `auth.ticket` from `POST /realtime/tickets`: 32 random bytes, SHA-256 in Redis, 30 s, GETDEL single use); MFA must be satisfied; rooms assigned by the server (`user:`, `session:`, `store:` for merchant portal sessions from active memberships); at most 5 sockets per user across instances; disconnect on `identity.sessions_revoked` / `identity.user_suspended` and a 5-minute session re-check. Evidence: realtime.int-spec.ts (9: token and ticket connect, refused token, ticket single use, connection limit, store fan-out to members only, customer fan-out, offer to the courier only, revocation disconnect), routing.spec.ts (9). Not built: `delivery:{id}` and `admin:operations` rooms |
| T-RT-002 | Outbox-driven realtime events | §12.2 | P0 | 001, T-FOUND-009 | DONE | DONE (session 24): worker `RealtimeFanout` maps outbox events (`order.placed`, `order.<status>`, `delivery.offered|assigned|at_store|picked_up|en_route|delivered|failed|searching`) to `order.created`, `order.status_changed`, `delivery.offer_created`, `delivery.assigned`, `delivery.status_changed` through the Redis emitter; minimal payloads with no personal data; order parties from ordering's public `OrderParties`. REST resync contract documented in docs/realtime-events.md and implemented in all three clients. Evidence: realtime.int-spec.ts, routing.spec.ts; merchant Playwright reaches "Live"; courier live_test.dart (6), customer live_order_test.dart (3), mobile-core realtime_test.dart (5). Not built: `notification.created`, `delivery.location_updated` |
| T-WEB-001 | merchant-web scaffold (TanStack Start, BFF, client) | §18 | P0 | T-AUTH-010, T-FOUND-017 | DONE | DONE (session 11): `apps/merchant-web` built like admin-web: AES-GCM sealed HttpOnly SameSite=Strict cookie (own name; 7 d, D-002c), CSRF middleware, single-flight refresh, MERCHANT_WEB sign-in, MFA verify/enrol when the account has or needs it, password reset, public invitation acceptance (code typed or from the URL fragment, never a query string), signed-in acceptance for existing members, memberships home, team page (owners: members, scoped invitations with one-time code, removal). Controls follow API capabilities; the API enforces them. Evidence: Vitest 18 (session cookie, money, branch time zone, hours), Playwright 2 journeys (owner + staff, CSRF 403, removal ends access), 9 of 10 local runs green (one failure, output lost, not reproduced in 5 back-to-back reruns). Known gaps: an existing account with no merchant membership cannot accept an invitation through the portal (T-AUTH-019); Arabic/RTL (T-WEB-012); Node production adapter (T-OPS-003, as admin-web) |
| T-WEB-002 | Merchant live order board | §18.2 | P0 | 001, T-ORDER-007 | DONE | DONE (session 24). Session 13: Orders tab (shown with `orders.handle`) with New / Accepted / Preparing / Ready columns, server-computed `secondsToAccept` countdown, one-click Accept / Start preparing / Mark ready with Idempotency-Key and `expectedStatus`, detail panel, reject with reason, tab title "(n) New orders". Session 24: live updates over Socket.IO (`useLive`, ticket from the BFF server function), the board refetches on events and on reconnect, a two-tone chime for a new order in this branch (can be switched off, remembered per browser), a Live / Connecting / Offline badge; polling stays as the safety net (10 s live, 5 s otherwise). Evidence: merchant-portal.spec.ts (4 journeys, incl. the badge reaching "Live"), merchant-web unit tests (18). Not verified by a person: the chime's sound in a real browser |
| T-WEB-003 | admin-web scaffold + order monitor | §18.3 | P0 | T-AUTH-010 | IN_PROGRESS | Done: TanStack Start scaffold, login, MFA enrolment/verify, overview, user lookup + suspend/activate on the real API (Playwright journey green ×3). Remaining: order monitor (needs Phase 5 orders) |

## Phase 6 — Dispatch & delivery

| ID | Title | § | Pri | Deps | Status | Acceptance (summary) |
|---|---|---|---|---|---|---|
| T-DELIVERY-001 | Courier profiles, onboarding, availability | §5.1 | P0 | Phase 5 | DONE | Only approved couriers go available. DONE (session 13): `courier_profiles` (city + market, vehicle, APPLIED/APPROVED/REJECTED/SUSPENDED, OFFLINE/AVAILABLE); `POST /me/courier-application` (verified phone), Operations `/admin/couriers` approve/reject/suspend/reinstate (new `couriers.manage`; audited); approval grants COURIER via identity `CourierAccountCommands`, suspension/rejection revoke it and end courier-app sessions; only APPROVED couriers go AVAILABLE (also CHECK); couriers get `courier.work`. Evidence: couriers.int-spec.ts (4) |
| T-DELIVERY-002 | Location ingest, latest position, retention | §16.3 | P1 | 001 | IN_PROGRESS | Implausible jumps flagged; retention job. Session 13: `POST /courier/me/location` accepted while online or holding a delivery; every point kept as a ping, only plausible ones (≤ 2 min old, ≤ 150 km/h) update the latest position (GiST index); future fixes refused. Evidence: location-rules.spec.ts (5), couriers.int-spec.ts. Remaining: the 30-day ping purge (T-OPS-006). Also remaining: a per-courier rate limit on location reports (planned "about 1 every 5 s") |
| T-DELIVERY-003 | Candidate selection | §8.7 | P0 | 001 | DONE | D-008: radius 3→5 km→max, location ≤2 min, ranking incl. cash exposure; straight-line PostGIS (D-020). DONE (session 13): `DispatchService.findCandidate` — same market, APPROVED + AVAILABLE, location ≤ DISPATCH_LOCATION_MAX_AGE_SECONDS, no active delivery, no active assignment (custody), no pending offer, not offered this delivery before; ST_DWithin 3 km then 5 km (maximum radius unset until approved); ranked by distance, freshness, longest idle, id. Evidence: dispatch.int-spec.ts. Session 15: radii, location freshness and the cash limit come from policies (`dispatch.radii` default 3/5/**8 km**, `dispatch.timing`, `courier.cash_limit`); cash deliveries skip couriers over their limit. Evidence: dispatch.int-spec.ts (8 km step), policies.int-spec.ts (a branch override changes the next search step) |
| T-DELIVERY-004 | Offers with TTL & atomic accept | §11.3 | P0 | 003 | DONE | §21.2 #3; expired offer rejected. DONE (session 13): one PENDING offer per delivery and per courier (partial unique), 45 s TTL on the database clock, decline/expiry → next courier, escalation once after 5 offers or 5 min (`delivery.escalated`), delayed BullMQ jobs `dispatch-<id>` / `offer-<id>` + 30 s sweep; atomic accept locking order → delivery → courier, eligibility + cash exposure re-checked, idempotent by key. Evidence: dispatch.int-spec.ts (5). Review fixes (session 13): parallel offers to the same courier skip instead of failing (`ON CONFLICT DO NOTHING`, tested); follow-up offers after decline, release, expiry or withdrawal are best effort; each sweep row is isolated; a courier whose earlier offer only EXPIRED is asked again once nobody fresh is left (decliners and releasers never); going offline or being suspended withdraws the pending offer at once |
| T-DELIVERY-005 | Courier transitions (arrived → delivered) | §10.2 | P0 | 004 | DONE | Expected-state check; order synced in same tx. DONE (session 13): arrived / picked-up (order READY, stock committed) / departed / delivered / release (before pickup only) — Idempotency-Key, `expectedStatus`, current-assignment check (409 ASSIGNMENT_NOT_CURRENT; 404 for couriers who never held it), order completed in the same transaction through the ordering port; customer details only during the assignment (D-023). Evidence: courier-flow.int-spec.ts (4) |
| T-DELIVERY-006 | Cash collection at delivery | §15.3 | P0 | 005 | DONE | Implemented by T-PAY-CASH-002 (cash collection with expected vs collected). DONE (session 13) via T-PAY-CASH-002 |
| T-LEDGER-001 | Minimal double-entry ledger (accounts, balanced immutable transactions, idempotent posting) | §14.4, D-013 | P0 | T-FOUND-008 | DONE | DONE (session 7, ADR-0009): engine only, no business postings (D-011/D-012). DB-enforced: deferred balance triggers on transaction and entry insert, composite FK for currency, append guard via trigger-stamped created_txid, immutability triggers + REVOKE UPDATE/DELETE/TRUNCATE from runtime role, single reversal. LedgerService ensureAccount/post/reverse/balance, idempotent replay incl. concurrency. Evidence: 14 unit tests (posting-rules.spec.ts), 17 integration tests (ledger.int-spec.ts) incl. raw-SQL bypass attempts and owner-role triggers |
| T-PAY-CASH-002 | Cash collection at handover (expected vs collected, discrepancy reason) | §15.3 | P0 | T-PAY-CASH-001, T-DELIVERY-005 | DONE | Collected amount recorded in delivery transaction; whole-rial rule per D-003a. DONE (session 13): `delivered` records collected cash separately from expected, outcome EXACT/SHORT/OVER/DISPUTED, collecting courier and time; SHORT/OVER/DISPUTED open a `cash_discrepancies` row (never courier debt or a new customer charge). Evidence: courier-flow.int-spec.ts |
| T-PAY-CASH-003 | Custody postings per delivery mode | §14.4, D-012, D-014 | P0 | T-LEDGER-001, T-PAY-CASH-002 | TODO | Approved development posting rules (docs/payments-and-settlements.md §4) incl. rounding, discrepancies, fee-ownership fallback; accounting review before real money (D-013). Unblocked (session 13): cash collection exists. Needs the posting rules wired to `delivery.delivered` with market and source ids; accounting review before real money (D-013) |
| T-PAY-CASH-004 | Courier cash handovers and the exposure limit | D-012 | P0 | T-PAY-CASH-002 | DONE | DONE (session 15): `courier.cash_limit` policy (market default, courier override, Finance); without a limit cash deliveries are neither offered nor assigned; couriers over it are skipped; Finance records handovers (`/admin/couriers/:id/cash/handovers`, never more than held, audited, append-only) and the Courier cash page shows cash in hand, exposure and the limit. Evidence: policies.int-spec.ts |
| T-DELIVERY-007 | Failure & reassignment | §8.7 | P0 | 005 | IN_PROGRESS | D-009 incidents with causes, custody and resolution; FAILED never implies RETURNED; post-pickup reassignment records custody transfer. Session 13: `failed` with the 8 D-009 causes (unreachable: 2 contact attempts + 10 min since departure, server clock; safety exempt), `delivery_incidents` (custody stays with the courier, cash EXPECTED until resolution), branch `confirm-return`, support resolution RETURNED_TO_STORE / DISPOSED / LOST with a responsible party (deliveries.manage, audited) → order FULFILLMENT_FAILED, cash NOT_COLLECTED. Evidence: incidents.int-spec.ts (4). Remaining: post-pickup reassignment with a custody transfer, the DELIVERED_LATER_BY_SUPPORT resolution |
| T-DELIVERY-008 | Admin manual dispatch | §5.1 | P1 | 004 | DONE | DONE (session 13): `POST /admin/deliveries/:id/assign` {courierId, reason} (deliveries.manage) runs the same locked acceptance path as a courier accept: same market, approved and online, no active assignment, cash exposure; ranking may be overridden, eligibility never; pending offers for the delivery and the courier are withdrawn; audited. Evidence: dispatch.int-spec.ts (escalated delivery assigned manually, then delivered) |
| T-DELIVERY-009 | Delivery confirmation PIN | D-025 | P0 | 005 | TODO | Hashed per-delivery code, expiry, attempt limit, single use; never shown to courier; audited support fallback; independent of cash collection. Unblocked (session 13). Required for online payments and for a configurable higher-risk cash rule (off); not needed for the current cash-only flow |
| T-SEC-003 | Concurrent offer acceptance tests | §21.2 #3 | P0 | 004 | DONE | Exactly one winner across N parallel accepts. DONE (session 13): six parallel accepts of one offer → exactly one assignment; database refuses a second pending offer per delivery and a second active delivery per courier. Evidence: dispatch.int-spec.ts |
| T-DELIVERY-010 | Courier payout rules and snapshot at acceptance | D-011 | P0 | T-DELIVERY-004 | TODO | Versioned per market (base + optional distance), fixtures refused in production, snapshot on `delivery_assignments.payout_minor` at acceptance; no rule → escalate with a reason, never fail the accept. Values not approved. D-011 approved (session 15): strategies fixed per delivery, fixed by zone (initial), base + distance, waiting and failed-delivery compensation, bonuses, audited adjustments; market, zone and justified courier rules (Finance); shown before acceptance, snapshotted with the rule version, never reduced retroactively; amounts entered in the dashboard |
| T-DELIVERY-011 | Merchant couriers and STORE_ONLY / STORE_FIRST_THEN_PLATFORM dispatch | D-014 | P1 | T-DELIVERY-004 | TODO | Merchant courier nomination and approval (D-022); store leg first, platform fallback with the audited fee-ownership adjustment (payments §4.4). Until then these deliveries stay PENDING and are never given to platform couriers |
| T-WEB-013 | Admin screens: couriers, escalated deliveries, manual assignment, incidents | §18.3 | P0 | T-DELIVERY-008 | DONE | DONE (session 14): admin-web **Couriers** (`couriers.manage`: application/approved/suspended/rejected tabs; approve, reject, suspend, reinstate with an audited reason; online state and location age) and **Deliveries** (`deliveries.manage`: deliveries nobody accepted with a picker from the new `GET /admin/deliveries/:id/assignable-couriers` and manual assignment; failed deliveries with the branch confirmation state and resolution; "returned to store" disabled until the branch confirms). Operational lists always refetch. Evidence: admin-console.spec.ts journey 4 (approve, assign an escalated delivery, suspension refused while the courier holds goods, resolve after the branch confirms, then suspend); dispatch.int-spec.ts (picker = exactly the assignable couriers) |
| T-WEB-014 | Merchant board: delivery status and return confirmation | §18.2 | P1 | T-WEB-002, T-DELIVERY-007 | DONE | DONE (session 14): cards show where the courier is; picked-up orders move to a "With the courier" column; after a failed delivery the card asks for the return confirmation and the panel's "Goods returned" calls `/merchant/orders/:id/confirm-return` (merchant views now carry `deliveryIncident`; repeating the confirmation keeps the first). Evidence: merchant-portal.spec.ts journey 4; incidents.int-spec.ts |

## Phase 7 — Notification channels

| ID | Title | § | Pri | Deps | Status | Acceptance (summary) |
|---|---|---|---|---|---|---|
| T-NOTIFY-001 | Notification records & in-app API | §17 | P1 | Phase 2 | BLOCKED | Persisted before external send |
| T-NOTIFY-002 | Versioned templates, ar/en | §17.3 | P1 | 001 | BLOCKED | No PII on lock-screen text |
| T-NOTIFY-003 | Push (FCM) adapter + device tokens | §17 | P1 | 001 | BLOCKED | Failure doesn't affect order (§21.2 #8) |
| T-NOTIFY-004 | Email adapter (Nodemailer; Mailpit dev) | §3 | P2 | 001 | BLOCKED | Retries with backoff |
| T-NOTIFY-005 | SMS adapter | §17 | P1 | D-019 | TODO | OTP never logged. Unblocked by D-019 (session 15); built as adapters of T-NOTIFY-007 |
| T-NOTIFY-006 | Failed-job review tooling | §13.3 | P1 | T-FOUND-009 | BLOCKED | Admin can inspect/retry DLQ |
| T-NOTIFY-007 | Communication provider registry with fallback chains | D-019 | P1 | T-NOTIFY-001 | TODO | Channels vs providers; ordered chains per country, market, channel and operator; Twilio, Vonage, httpSMS, WhatsApp authentication templates; one authoritative OTP challenge across retries; health, latency and cost; no development provider in production |
| T-MAPS-001 | Map, geocoding and routing provider abstraction | D-020 | P2 | T-GEO-006 | TODO | Presentation, tiles, geocoding, reverse geocoding, routing and travel time as separate ports; admin selection; licensing and attribution; straight-line distance never shown as road distance |

## Phase 8 — Payments & settlements

| ID | Title | § | Pri | Deps | Status | Acceptance (summary) |
|---|---|---|---|---|---|---|
| T-PAYMENT-001 | Payment aggregate & cash payment records | §8.8 | P0 | Phase 4 | BLOCKED | Superseded for cash by T-PAY-CASH-001 (Phase 4); online payment aggregate stays here |
| T-PAYMENT-002 | Provider port + fake sandbox adapter | §15.1 | P1 | 001 | TODO | Fake clearly non-production. Unblocked by D-018a (session 15): provider registry with capabilities (T-PAYMENT-006), Stripe test mode first (T-PAYMENT-007) |
| T-PAYMENT-003 | Webhook verification, idempotency, ordering | §15.2 | P1 | 002 | BLOCKED | §21.2 #4, #5 |
| T-PAYMENT-004 | Refunds (full/partial) | §8.8 | P1 | 003 | BLOCKED | §21.2 #12 |
| T-PAYMENT-005 | Reconciliation of unknown states | §23.3 | P1 | 003 | BLOCKED | Timeout-after-success recovered |
| T-PAYMENT-006 | Payment provider registry, capabilities and admin management | D-018a | P1 | T-PAYMENT-002 | TODO | Methods distinct from providers; per country, market and currency; sandbox/production; encrypted credential references never returned; enable, order, test connection, health, webhook and reconciliation status |
| T-PAYMENT-007 | Stripe adapter, test mode | D-018a | P1 | T-PAYMENT-006 | TODO | Official SDK, hosted collection, verified webhooks, amount/currency/market/order checks, idempotency, no automatic provider switch after an uncertain outcome; production needs account eligibility and the settlement model (open) |
| T-SETTLEMENT-001 | Double-entry ledger | §14.4 | P0 | D-013 | BLOCKED | Superseded by T-LEDGER-001 (moved to Phase 6, D-013 approved); this row now covers ledger reports |
| T-SETTLEMENT-002 | Posting rules per business event | §14.4 | P0 | 001 | BLOCKED | Idempotent posting by source event |
| T-SETTLEMENT-003 | Cash reconciliation (courier remittance) | §15.3 | P0 | 001 | IN_PROGRESS | Shortage requires reason + approver. Session 15: Finance records courier cash handovers (`courier_cash_handovers`, append-only, never more than held, audited) and the exposure uses held = collected − handed in (T-PAY-CASH-004). Remaining: shortage review with approver, daily reconciliation schedule (policy), ledger postings (T-PAY-CASH-003) |
| T-SETTLEMENT-004 | Merchant & courier settlement statements | §8.9 | P1 | 002 | BLOCKED | Statement totals = ledger balances; four-eyes payouts (D-017b); partial payouts as payout rows; UNKNOWN outcomes reconciled |
| T-SETTLEMENT-005 | Admin financial reports | §8.9 | P1 | 004 | BLOCKED | Reconciles with ledger |

## Phase 9 — Applications

| ID | Title | § | Pri | Deps | Status | Acceptance (summary) |
|---|---|---|---|---|---|---|
| T-MOBILE-001 | Flutter toolchain, Melos decision, Dart client | §19 | P0 | Flutter SDK | DONE | Session 18: Flutter 3.50.1 / Dart 3.14 installed; pub workspace (root pubspec.yaml, one committed pubspec.lock; Melos not needed, ADR-0013); `apps/customer-mobile` and `apps/courier-mobile` (Android + iOS, placeholder identifiers pending the owner) with Riverpod wiring and a session-state shell; Dart client (T-FOUND-018); `packages/mobile-core`: secure token storage per app, single-flight refresh stored before retries, no refresh loop, public operations never refreshed, request IDs, sealed ApiFailure; an unreadable keystore signs out instead of hanging; a lossless session-state stream (28 tests, mutation-checked); CI `mobile` job (format, analyze --fatal-infos, test). Session 19: CI `android` job builds debug APKs of both apps on GitHub's Android SDK; DONE once it passes. iOS not built (needs a macOS runner). DONE (session 19): the customer app builds as a debug APK on the Windows dev machine (Flutter 3.50.1, Android SDK 36, NDK 28.2.13676358, Gradle 9.5.0 pinned by SHA-256) and runs on a real phone (Samsung SM-G990U2, Android 14). The CI `android` job died on runner disk space; the fix (free disk, arm64 only) is committed and runs on the next push. iOS not built (needs a macOS runner) |
| T-MOBILE-002 | Customer app shell (auth, routing, RTL, secure storage) | §19.1 | P0 | 001, T-AUTH-002 | DONE | Session 19: sign-in, registration (adopts the CUSTOMER_APP session the API issues), phone verification (uses the code sent at registration; "Send code" after a restart; ALREADY_VERIFIED reloads), password reset by SMS code, sign-out; one go_router with refreshListenable and a pure redirect gate (splash / public / verify / home, no loops); Arabic default and RTL, English when the device asks; every auth error code mapped to Arabic and English, request ID in the fallback; Arabic-Indic digits sent as ASCII; phone and code fields left to right; offline profile load offers a retry, no automatic retries. Evidence: 19 tests (gate table 6, digits 2, widget flows 11, including a pending code never carried to the next account on the real Dio/session/router stack against the fake API). Open: not run on an emulator or device; the whole app waits for a verified phone (D-021 needs it only for ordering, see open-decisions); store identifiers pending. DONE (session 19): verified on a real phone (Android 14) against the local API through `adb reverse`: secure-storage restore at start, registration (CUSTOMER_APP session), the development SMS code from the worker, phone confirmation (database shows the phone verified), home, sign-out (server session revoked with reason LOGOUT, device cleared), sign-in again straight to home, wrong password shows the message. The phone runs in English, so Arabic and RTL are covered by the widget tests, not seen on the device; password reset is widget-tested only. Product question open: the verified-phone gate over the whole app (open-decisions) |
| T-MOBILE-003 | Customer browse, cart, checkout | §19.1 | P0 | 002, Phase 4 | DONE | DONE (session 20): delivery address from the device location plus a landmark (no map, D-020; debug-only Aden development point); stores for the delivery address with MARKET_AMBIGUOUS market choice, not-covered and empty states, open state from the server; menu with categories and a product sheet (variants, option groups, quantity); server cart (CART_STORE_MISMATCH asks before replacing); checkout on the server quote with no client-side totals, one Idempotency-Key per quote reused on retry, QUOTE_CHANGED shows the fresh quote and confirms again, QUOTE_ALREADY_USED opens my orders, an unverified phone goes to verification and returns (owner decision: browse before verifying), grocery missing-items policy; order screen and my orders (refresh, no live tracking: T-MOBILE-004). Money formatted from minor-unit strings with BigInt (0/2/3 digits). Evidence: 43 customer tests (shop flows 13 incl. lost-response retry with one order, mutation-checked; money 8; gate 9); a real cash order placed on an Android 14 phone against the local API (3 × Zurbian + delivery = 8,000.00 YER, PLACED). Not seen on the device: Arabic/RTL (phone in English), the grocery path, QUOTE_CHANGED |
| T-MOBILE-004 | Customer order tracking & notifications | §19.1 | P0 | 003, T-RT-002 | IN_PROGRESS | Session 24 (with T-RT-002): the open order screen and my orders refetch on `order.status_changed` / `delivery.status_changed` for that order and on every reconnect (REST resync). Evidence: live_order_test.dart (3, the order-id filter mutation-checked). Remaining: notifications when the app is closed (T-NOTIFY-001/003), courier position on a map (needs `delivery:{id}` rooms and D-020). Not yet seen on a phone |
| T-MOBILE-005 | Courier app shell & availability | §19.2 | P0 | 001, T-DELIVERY-001 | DONE | DONE (session 21): COURIER_APP sign-in, password reset and sign-out (goes offline first); work screen with name, status and vehicle; go online takes a location fix first (permission, GPS), then sets AVAILABLE and sends that fix, so without a location the courier stays offline; while online and in the foreground a position every 15 s; stops on offline, sign-out or background; profile reloaded on resume; COURIER_NOT_ON_DUTY reloads the profile and stops sharing; refusals (not a courier, suspended) shown with the reason; Arabic default and RTL. Evidence: 15 widget and gate tests on a scripted courier API; verified on an Android 14 phone against the local API: sign-in, online (5 positions in about a minute, one every 15 s, in `courier_location_pings`), offline (profile OFFLINE), sign-out (COURIER_APP session revoked with LOGOUT, the customer session untouched). Found: nullable enums in the contract forbade null, so the Dart client refused `flag: null` on every accepted position (fixed in the OpenAPI document). Dev setup: `demo:courier` makes an existing account an approved courier |
| T-MOBILE-006 | Courier offers & delivery flow, offline resync | §19.2 | P0 | 005, T-DELIVERY-005 | DONE | DONE (session 22): offer card (store, straight-line distances, cash, countdown by the server clock; accept with one Idempotency-Key per offer, decline; no customer details before acceptance, D-023); delivery card (pickup and drop-off, customer contact and notes, items, cash; one next step per status, picked up only once the order is READY; delivered with the cash kept, Arabic digits accepted; a dispute only through a separate confirmed action; give back before pickup with a reason; report a problem after pickup with the D-009 causes and contact attempts); every action sends expectedStatus and keeps its Idempotency-Key until it succeeds; after a network failure the next tap fetches the delivery first and acts only if it is unchanged (plan §21.2 #10); 409s show the delivery as it is now; polling every 5 s in the foreground until push; call the customer and open the phone maps app; debug-only development location in Aden. API: currencyExponent on offers and deliveries. Evidence: 17 job tests (resync, same-key retry and expectedStatus mutation-checked), parseMoneyInput tests, courier-flow and dispatch integration suites; end to end on an Android 14 phone against the local API: customer app order, merchant portal accept/prepare/ready, courier offer, accept, arrived, picked up, departed, delivered (order COMPLETED, cash 2,800.00 YER COLLECTED). Found on the phone: an accidental dispute tick (fixed: separate confirmed action); an offer expired while the courier app was in the background (expected until push and background work, T-RT-001/002, T-NOTIFY-003, T-MOBILE-007) |
| T-MOBILE-007 | Courier background location | §16.3 | P1 | 006 | DONE | DONE (session 23, Android; iOS configured, not verified on a device): while online a location stream runs under the geolocator foreground service (ongoing "on duty" notification, wake lock), started only while the app is in front; position sharing every 15 s and offer checks every 5 s continue in the background; a new offer rings (flutter_local_notifications 23.0.3) with the store and the cash, cleared when the offer is accepted, declined or gone; refused notifications show a hint; stopped on offline, sign-out or server off-duty; compileSdk 37 for the plugin. Evidence: 8 on-duty tests (background sharing and background offer alert mutation-checked); on an Android 14 phone with the courier app in the background (customer app in front): positions every 15 s without a gap (04:29:50 to 04:33:09), the offer notification rang, tapped, accepted 9 s after it was made, delivered. Not covered: a phone reboot or the app killed by the system (push, T-NOTIFY-003), battery-optimisation exemptions on aggressive vendors |
| T-WEB-004 | Merchant catalog & inventory UI | §18.2 | P0 | T-WEB-001, Phase 3 | DONE | DONE (session 11): branch page (open/pause, busy mode, details with exact minor-unit money entry using the market currency exponent from the API, full-week hours editor with midnight = 24:00, closures entered in the branch time zone), menu page (categories show/hide, products with variants and option groups, price edit, soft delete, sold out/available for products, variants and options), stock page for TRACKED branches (on hand / reserved / available, count with reason). Evidence: Playwright journey 1 (hours → open now, closure → temporarily closed, busy, 1500.505 refused, menu, stock 0 → 40 → 41), journey 2 (staff: read-only settings and stock, availability allowed). Product images wait for T-CATALOG-003 (storage) |
| T-WEB-012 | Arabic/RTL localisation of merchant-web (ar default, en) | §19.4, NFR-13 | P1 | T-WEB-001 | TODO | Same criteria as T-WEB-010 for the merchant portal |
| T-WEB-005 | Merchant settlements view | §18.2 | P1 | Phase 8 | BLOCKED | Matches ledger |
| T-WEB-006 | Admin merchants/stores/couriers/customers | §18.3 | P0 | T-WEB-003 | IN_PROGRESS | Staff part DONE (session 6). Merchants part DONE (session 10): /merchants list/create, detail with status actions, branches, invitations (one-time code), members; Playwright journey 3. Remaining: couriers and customers directories (Phase 6 / list endpoints) |
| T-WEB-007 | Admin dispatch & order intervention | §18.3 | P0 | Phase 6 | BLOCKED | Manual assign works |
| T-WEB-008 | Admin finance (payments, cash, settlements) | §18.3 | P1 | Phase 8 | BLOCKED | Four-eyes if D-017b |
| T-WEB-009 | Admin audit log & support tickets | §18.3 | P1 | T-SUPPORT-001 | BLOCKED | Read-only audit |
| T-WEB-010 | Arabic/RTL localisation of admin-web (ar default, en) | §19.4, NFR-13 | P1 | T-WEB-003 | TODO | All UI strings externalised; dir=rtl layouts verified; API error codes mapped to localised messages |
| T-WEB-011 | Admin geography screens (cities, service areas) | §18.3 (service-areas) | P0 | T-GEO-001 | DONE | DONE (session 9): /geo cities list + create + activate/deactivate; /geo/$cityId areas with GeoJSON paste (geometry, Feature or one-feature FeatureCollection), outline preview (no map provider, D-020), activate/deactivate, replace boundary; API errors shown in plain language incl. the PostGIS reason. Nav gated by geo.manage (API enforces). Evidence: 4 Vitest tests (geojson.test.ts), Playwright journey 3 (Operations: bad tz, duplicate code, invalid JSON, self-crossing polygon, FeatureCollection → active area ~30 km², deactivate, replace boundary with a 5 000-point outline ≈ 190 kB through the BFF), 3 consecutive green runs |
| T-SUPPORT-001 | Support tickets & notes API | §8.11 | P1 | Phase 4 | BLOCKED | Support role limits |
| T-REVIEW-001 | Reviews API | §8.11 | P2 | Phase 6 | BLOCKED | Only after DELIVERED; one per order |
| T-E2E-001 | Playwright critical flows | §21.1 | P0 | T-WEB-002 | IN_PROGRESS | Playwright runs in CI config; first critical flow (staff sign-in + MFA + admin action + CSRF) green. Merchant portal journeys (owner and staff) added in session 11 and wired into CI. Merchant/admin order flows follow their modules |

## Phase 10 — Performance, security & pilot

| ID | Title | § | Pri | Deps | Status | Acceptance (summary) |
|---|---|---|---|---|---|---|
| T-OPS-001 | OpenTelemetry traces/metrics + error tracker | §23.1 | P0 | Phase 1 | BLOCKED | Waits on hosting decision for exporter (D-026); in-process instrumentation can start earlier |
| T-OPS-002 | Dashboards & alerts | §23.1 | P0 | 001 | BLOCKED | Alerts for queue age, 5xx, disk, backups |
| T-OPS-003 | Staging environment & deploy pipeline | §22.2 | P0 | D-026 | BLOCKED | Deploy + rollback rehearsed. Includes choosing the production Node runtime for TanStack Start apps (Nitro adapter; bundled docs point to a nightly build). Blocker: D-026 |
| T-OPS-004 | Backups & restore drill | §23.2 | P0 | 003, D-024 | BLOCKED | RPO 15 min / RTO 4 h targets (D-024) proven only by a restore drill; restore never re-executes payments or payouts |
| T-OPS-005 | Reverse proxy, TLS, prod compose hardening | §22.5 | P0 | 003 | BLOCKED | TLS only; DB/Redis not exposed |
| T-OPS-006 | Retention jobs | §16.3 | P1 | Phase 1 | TODO | D-023 initial policy: configurable periods; legal holds; irreversible purges disabled in production until legal review |
| T-OPS-007 | k6 load tests | §21.1 | P1 | Phase 6 | BLOCKED | Targets agreed and met |
| T-OPS-008 | Runbooks & pilot training | §24 P10 | P0 | Phase 9 | BLOCKED | Support procedures (§25) |
| T-OPS-009 | Pilot launch checklist | §25 | P0 | all | BLOCKED | All §25 items evidenced |
| T-SEC-004 | Security review (ASVS L2), dependency scanning | §20 | P0 | Phase 9 | BLOCKED | Findings resolved or accepted |
