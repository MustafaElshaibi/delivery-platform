# Progress

_Last updated: 2026-11-24, end of session 3. Latest handover: [`docs/sessions/2026-11-24-session-03.md`](docs/sessions/2026-11-24-session-03.md)_

## Current phase

| Phase | Status |
|---|---|
| 0 Requirements & contracts | 3 of 11 tasks done. Approvals recorded (D-001, 002, 003, 013, 014, 016, 017, 018). The state-machine and finance proposals (D-003a, D-005 to D-012) are waiting for you. |
| 1 Foundation | 17 of 20 done. Still open: T-FOUND-012 (image size), T-FOUND-013 (CI has never run) and T-FOUND-018 (Dart client, Flutter not installed). |
| **2 Identity & access** | **13 of 18 done.** The API is complete per D-002 and D-017. |
| 3–10 | Not started. Phase 3 needs D-004 (seed only) and D-022 (onboarding) for some tasks. |

Counts are computed from [`TASKS.md`](TASKS.md): 132 tasks in total; 33 done, 4 in review, 2 in progress, 87 blocked and 6 todo.

## Implemented and verified

| Area | Evidence |
|---|---|
| Platform: HTTP pipeline, config, logging, health, outbox (at-least-once, fenced), idempotency (fenced, atomic with the business transaction), audit log (runtime role cannot tamper) | Unit, e2e and integration suites |
| Restricted runtime DB role; migrations run as the owner | `platform-data.int-spec.ts` (all tests run as the runtime role) |
| Identity: register, login, refresh rotation with reuse detection, logout, sessions, lockout | `identity.int-spec.ts` |
| OTP verification, password reset and change, phone/email change, with limits in the DB | `identity.int-spec.ts` |
| Admin MFA (TOTP, recovery codes, replay and attempt limits); staff must enroll | `identity.int-spec.ts` |
| RBAC with permissions; escalation rules; suspension takes effect on the next request | `identity.int-spec.ts` |
| First-admin bootstrap CLI and secrets generator | Run against the dev DB: created, refused a second run, refused when the password is missing |
| Rate limiting (Redis, fail-open) | 429 and `Retry-After` integration test |
| OpenAPI lint plus typed TypeScript client (`@dp/api-client`) | `pnpm openapi:lint` valid; client builds and contract check compiles |

**Tests (2026-11-24):** unit 30/30, e2e 13/13, integration 34/34. The integration suite passed 5 consecutive runs, each exiting in 16–20 s.

## Issues found this session

| Issue | Type | Status |
|---|---|---|
| Shutdown order: Prisma and Redis closed before the relay and consumer stopped, so the relay could reconnect and keep the process alive. This explains the intermittent hang and also affects container SIGTERM. | Confirmed defect | Fixed |
| `@nestjs/throttler` 6.8 (CommonJS) is incompatible with ESM NestJS 12 under Jest | Confirmed incompatibility | Replaced by an in-house guard |
| The password policy missed national-format phone numbers in passwords | Confirmed defect | Fixed |
| The OpenAPI document declared no security, so clients could not tell public routes from protected ones | Confirmed contract defect | Fixed: root bearer plus explicit public routes |
| Rate-limit tests leaked Redis blocks into the next run | Test isolation defect | Fixed |
| Prisma 7 lazy WASM loading conflicts with Jest when background loops start | Test-environment issue | Documented and handled in `beforeAll` |
| `openapi-typescript` 7.13 declares a peer of TypeScript ^5 | Possible risk | Verified working on TS 6; tracked in ADR-0002 |
| Refresh-token reuse detection logs out a mobile client that retries after a lost response | Product trade-off | Accepted; single-flight refresh required in the apps |

## Not done or not verified

- CI has never run, because there is no GitHub remote.
- The Docker image is about 900 MB (T-FOUND-012).
- The image was not rebuilt after the identity changes.
- Merchant memberships and branch scoping (T-AUTH-006) need Phase 3 merchants.
- The BFF cookie sessions with CSRF (T-AUTH-010) and the Socket.IO auth consumer (T-RT-001) are not built.
- No real SMS or email provider (D-019): production OTP is impossible by design until then.
- Addresses CRUD (T-USER-001) is unblocked but not started.

## Decisions needed from you

1. **D-003a:** money rules, including whole-rial cash rounding. Blocks pricing (Phase 4).
2. **D-005, D-006, D-007:** the five-domain state machines and the cancellation matrix in `docs/order-lifecycle.md`. Blocks orders.
3. **D-011, D-012:** commission and fee ownership, and the cash custody postings in `docs/payments-and-settlements.md`. These need accounting review.
4. **D-004:** launch city and currency regime.
5. **D-022:** merchant and courier onboarding. Blocks Phase 3 merchant creation.
6. **D-002b:** confirm that only a delivered OTP proves phone ownership, so an admin cannot verify a phone manually.

## Next recommended tasks (no decision needed)

1. T-USER-001 addresses CRUD.
2. T-LEDGER-001 minimal double-entry ledger. The structure is approved and it has no business-rule dependency.
3. Phase 3 groundwork that does not depend on D-022: the PostGIS extension and geo schema (T-GEO-001 without seed values), and the catalog data model.
4. T-FOUND-012 image size.
5. Push to a remote, with your authorization, so CI runs.
