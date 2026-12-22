# Testing strategy

> Sources: plan §21 and §25. Tests are prioritised by risk. Anything that depends on PostgreSQL or Redis behaviour is tested against **real** PostgreSQL and Redis, never mocks.

## Test layers

| Layer (plan §21.1) | Tool | Location | Needs | Status |
|---|---|---|---|---|
| Unit (API) | Jest 30 (ESM, ts-jest) | `apps/api/src/**/*.spec.ts` | none | Implemented |
| Unit (web) | Vitest | `apps/admin-web/tests/unit`, `apps/merchant-web/tests/unit` | none | Implemented |
| API / E2E (HTTP pipeline) | Jest + Supertest | `apps/api/test/e2e` | none | Implemented |
| Integration | Jest + Supertest + real PostgreSQL, Redis, object storage and Mailpit | `apps/api/test/integration` | `pnpm infra:up`, `pnpm db:migrate:test` | Implemented |
| Authorization | part of the integration suite | `authorization-routes.int-spec.ts` (every route), `authorization-ownership.int-spec.ts` | as integration | Implemented |
| Contract | OpenAPI drift check and lint; Dart client regenerated and analysed | `packages/api-spec`, `packages/mobile-core/test/contract_test.dart` | none | Implemented (CI) |
| Web UI E2E | Playwright | `apps/admin-web/tests/e2e`, `apps/merchant-web/tests/e2e` | the full local stack | Implemented |
| Flutter unit and widget | `flutter_test` | `packages/mobile-core/test`, `apps/*-mobile/test` | none | Implemented (CI) |
| Flutter integration | `integration_test` | none | devices or emulators | **Missing** |
| Load | k6 | none | a staging environment | **Missing** |

CI (`.github/workflows/ci.yml`) runs lint, format, typecheck, the schema drift check, the API unit, e2e and integration suites, both web unit and browser suites, the OpenAPI lint, the dependency audit and the Flutter analysis and tests.

## Running

```powershell
pnpm rules:check        # the approved plan and migrations on main are unchanged
pnpm test:unit          # API unit tests
pnpm test:e2e           # HTTP pipeline, no database
pnpm test:integration   # needs infra:up and db:migrate:test
pnpm --filter @dp/admin-web test
pnpm --filter @dp/merchant-web test
pnpm --filter @dp/admin-web test:e2e       # builds the API and client, then Playwright
pnpm --filter @dp/merchant-web test:e2e
```

One integration file (from `apps/api`, after `pnpm prisma:generate`):

```powershell
node --experimental-vm-modules node_modules/jest/bin/jest.js -c jest.integration.config.js --runInBand test/integration/orders.int-spec.ts
```

## Conventions

- Integration tests run serially (one worker, which `workerIdleMemoryLimit` restarts between files: Jest keeps memory from every file, and the whole suite in one process ran past 4 GB) against the database and Redis DB named in `.env.test`; an advisory lock stops a second run on the same database.
- **The test database is reused between runs** and append-only rows (audit, ledger, order history) can never be deleted. A test must therefore not assume an empty table:
  - phone numbers come from `customer()` or `unusedPhone(prisma)` (`test/helpers`), never from a bare random number;
  - a test that waits for its own events calls `emptyEventBacklog(prisma)` first, because pending events of earlier files are delivered oldest first;
  - other data uses unique IDs, and assertions are scoped to them.
- `pnpm --filter @dp/api db:test:reset` recreates the test database ([runbook](runbooks/local-development.md)). Integration runs print that command once the database passes 200 MB.
- **Concurrency tests** run real parallel operations with `Promise.all` against PostgreSQL and assert the invariant.
- **Mocking** uses Nest DI (custom providers), because ESM forbids `jest.mock`. Only external providers are faked, and every fake is clearly named.
- **Probe routes.** Test-only HTTP controllers live in the test files (for example `__probe`) and are never registered in application modules.
- A wall-clock wait in a test is a guard against a hang, never the thing being asserted.

## Browser tests

Both suites start their own API, worker and web server against `.env.test`. The API processes run with `ENV_FILE=none`, so the root `.env` is never read: what the test configuration does not set stays unset. Each suite bootstraps its own administrator and reference data, so it runs on a freshly migrated database, after the other suite, and repeatedly. Each run uses its own storage buckets, named after the API port.

| Variable | Default (admin / merchant) | Use |
|---|---|---|
| `E2E_API_PORT` | 3100 / 3100 | the API under test |
| `E2E_WEB_PORT` | 3002 / 3001 | the web app under test |
| `E2E_WEB_BUILT` | unset | `true` tests the production build of the console instead of `vite dev` (CI does). First run `NODE_ENV=production pnpm build` and copy `infrastructure/docker/web/serve.mjs` into the app's `dist/` |
| `E2E_CHROMIUM_PATH` | unset | run a preinstalled Chromium instead of the Playwright download |

## Critical tests from plan §21.2

Checked against the specs on 2026-12-21. Files are under `apps/api/test/integration` unless a path is given.

| # | Scenario | Proven by | State |
|---|---|---|---|
| 1 | The same `Idempotency-Key` twice creates no second order | `orders.int-spec.ts` | Covered |
| 2 | Two customers want the last unit: reserved once | `orders.int-spec.ts`, `catalog-inventory.int-spec.ts` | Covered |
| 3 | Two acceptances of one offer at the same time: one wins | `dispatch.int-spec.ts` (parallel accepts; one pending offer per delivery and per courier), `authorization-ownership.int-spec.ts` (another courier's offer) | Covered. A delivery is offered to one courier at a time, so two couriers never hold the same offer |
| 4 | The same payment webhook more than once: one effect | `payment-webhooks.int-spec.ts` (50 concurrent copies), `stripe-webhooks.int-spec.ts` | Covered |
| 5 | Late or out-of-order webhooks do not move a payment backwards | `payment-webhooks.int-spec.ts`, `stripe-webhooks.int-spec.ts` | Covered |
| 6 | A customer reads another customer's order: refused | `authorization-ownership.int-spec.ts` | Covered |
| 7 | A member changes a store that is not theirs: refused | `authorization-ownership.int-spec.ts` | Covered |
| 8 | Push fails after the order is saved: order intact, push retried | `push.int-spec.ts` | Covered (fake provider) |
| 9 | Worker fails and restarts: work recovered | `outbox.int-spec.ts` (expired lease, fencing), `payment-webhooks.int-spec.ts` (stored but never queued), `online-refunds.int-spec.ts` (crash around the provider call) | Covered at the outbox and handler level. No test kills a running worker process |
| 10 | Courier loses the network: state resynced before a sensitive action | `apps/courier-mobile/test/jobs_test.dart`, `live_test.dart` | Covered by widget tests against a fake API; no device test |
| 11 | Cancel after stock was reserved: reservation released consistently | `order-lifecycle.int-spec.ts`, `staff-orders.int-spec.ts`, `lifecycle-invariants.int-spec.ts` | Covered |
| 12 | Partial refund: payment and settlement records updated with an audit trail | `online-orders.int-spec.ts` (a revision refunds the difference), `online-refunds.int-spec.ts`, `cash-refunds.int-spec.ts` | Covered |
| 13 | Database down or disk full: clear alerts and procedures | `readiness.int-spec.ts` (503 when a dependency is down) | **Partly missing**: no alerting stack (T-OPS-002), nothing tests a full disk |
| 14 | A backup restores into a new environment | `deploy/backup/drill.sh` | **No automated test**: a manual local drill (T-OPS-004); CI only validates the backup configuration |
