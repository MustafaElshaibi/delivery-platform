# Testing strategy

> Sources: plan §21 and §25. Tests are prioritised by risk. Anything that depends on PostgreSQL or Redis behaviour is tested against **real** PostgreSQL and Redis, never mocks.

## Test layers

| Layer | Tool | Location | Infra needed | Status |
|---|---|---|---|---|
| Unit | Jest 30 (ESM, ts-jest) | `apps/api/src/**/*.spec.ts` | none | **[Implemented]** 20 tests |
| API / E2E (HTTP pipeline) | Jest + Supertest | `apps/api/test/e2e` | none | **[Implemented]** 12 tests |
| Integration | Jest + real PostgreSQL + Redis | `apps/api/test/integration` | `infra:up`, `db:migrate:test` | **[Implemented]** 19 tests |
| Contract | OpenAPI drift check in CI; Dart client regenerated and analysed in CI | `packages/api-spec`, `packages/mobile-core/test/contract_test.dart` | none | **[Implemented]** (Dart client session 18) |
| Web UI E2E | Playwright | `apps/*-web/tests` | full stack | [Planned] |
| Flutter | `flutter_test` (unit and widget, Dart VM); `integration_test` later | `packages/mobile-core/test`, `apps/*-mobile/test` | none (devices for integration) | **[Implemented]** session layer (28), customer app 19 (redirect gate table, digits, 11 widget flows), courier shell 1; CI builds Android debug APKs; device tests need an Android SDK or devices |
| Load | k6 | `tests/performance` | staging | [Planned] |
| Security | Authorization suite and manual review | `test/integration/authz` | full API | [Planned] |

Last verified run: 2026-11-24, on Windows 11, Node 24.13, PostgreSQL 18 + PostGIS 3.6 and Redis 8.10 in Docker. All 51 tests passed. Output is recorded in [`sessions/2026-11-24-session-01.md`](sessions/2026-11-24-session-01.md).

## Conventions

- Integration tests run serially (`--runInBand`) against the `delivery_test` database and Redis DB 1. They clean only the tables they write to. Audit rows are never truncated (they are append-only); tests use unique resource IDs instead.
- **Concurrency tests** run real parallel operations with `Promise.all` against PostgreSQL and assert the invariant. Example: 120 outbox rows drained by 3 concurrent relays, each row published exactly once.
- **Mocking** uses Nest DI (custom providers), because ESM forbids `jest.mock`. Only external providers are faked, and every fake is clearly named.
- **Probe routes.** Test-only HTTP controllers live in the test files (for example `__probe`) and are never registered in application modules.

## Critical tests from plan §21.2

Mapped to tasks; status as of today.

| # | Scenario | Task | Status |
|---|---|---|---|
| 1 | Same `Idempotency-Key` twice creates no duplicate order | T-ORDER-002 | Service-level semantics tested (replay, 409, 422, concurrent). HTTP order test pending. |
| 2 | Two customers buy the last unit | T-INVENTORY-002, T-SEC-002 | Pending |
| 3 | Two couriers accept the same offer | T-SEC-003 | Pending |
| 4 | Duplicate payment webhook | T-PAYMENT-003 | Pending |
| 5 | Late or out-of-order webhook | T-PAYMENT-003 | Pending |
| 6 | Customer reads another customer's order | T-SEC-001 | Pending |
| 7 | Member edits a store they don't belong to | T-SEC-001 | Pending |
| 8 | Push fails after the order is saved | T-NOTIFY-003 | Foundation tested: failed handler is retried and the business change is unaffected |
| 9 | Worker crash and restart | T-FOUND-009 | Lease recovery and re-publish de-duplication tested |
| 10 | Courier network loss | T-MOBILE-006 | Pending |
| 11 | Cancel after reservation releases stock | T-ORDER-005 | Pending |
| 12 | Partial refund updates the ledger | T-PAYMENT-004 | Pending |
| 13 | Database down or disk full raises alerts | T-OPS-002 | Readiness 503 tested; alerts pending |
| 14 | Restore a backup to a new environment | T-OPS-004 | Local drill passes (`bash deploy/backup/drill.sh`); production pending |
