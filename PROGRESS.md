# Progress

_Last updated: 2026-11-25, end of session 6. Latest handover: [`docs/sessions/2026-11-25-session-06.md`](docs/sessions/2026-11-25-session-06.md)_

## Current phase

| Phase | Status |
|---|---|
| 0 Requirements & contracts | 3 of 11 tasks done. Approvals recorded (D-001, 002, 003, 013, 014, 016, 017, 018). The state-machine and finance proposals (D-003a, D-005 to D-012) are waiting for you. |
| 1 Foundation | 17 of 20 done. Still open: T-FOUND-012 (image size), T-FOUND-013 (CI has never run) and T-FOUND-018 (Dart client, Flutter not installed). |
| **2 Identity & access** | **15 of 18 done.** The API is complete per D-002 and D-017. Customer addresses (T-USER-001) and browser sessions (T-AUTH-010) are done. |
| 9 Applications | **admin-web on the real API:** staff sign-in, mandatory MFA, overview, user lookup with suspend/activate and role management, staff creation, and a public password-reset page (T-WEB-003, T-AUTH-010, staff part of T-WEB-006). Flutter is still blocked by the missing SDK. |
| 3–8, 10 | Not started. Phase 3 needs D-004 (seed only) and D-022 (onboarding) for some tasks. |

Counts are computed from [`TASKS.md`](TASKS.md): 133 tasks in total; 35 done, 4 in review, 5 in progress, 84 blocked and 5 todo.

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
| Customer addresses: owner-only CRUD, soft delete, one default under concurrency, limit 20, pin and phone validation, snapshot contract for ordering | `addresses.int-spec.ts` (7 tests) |
| admin-web staff management: create staff (permission-gated), grant/revoke roles, password reset with emailed code; `/me` returns server-computed permissions | Playwright journey 2: create OPS_ADMIN → code via the real worker → set password → MFA → least privilege; 3 runs green |
| admin-web BFF: sealed HttpOnly SameSite=Strict session cookie, CSRF middleware, server-side token refresh with de-duplication; no tokens or secrets in the browser bundle | 6 Vitest unit tests; Playwright journey (real API and test DB) passed 3 times in a row; build output checked |
| OpenAPI lint plus typed TypeScript client (`@dp/api-client`) | `pnpm openapi:lint` valid; client builds and contract check compiles |

**Tests (2026-11-25):** API unit 30/30, e2e 13/13, integration 43/43; admin-web unit 6/6 and Playwright 2/2 (3 consecutive runs), all against real PostgreSQL and Redis.

## Issues found this session

| Issue | Type | Impact | Status | Approval needed? |
|---|---|---|---|---|
| Shutdown order: Prisma and Redis closed before the relay and consumer stopped, so the relay could reconnect and keep the process alive. This explains the intermittent hang. | Confirmed defect | Worker containers could hang on SIGTERM | Fixed | No |
| `@nestjs/throttler` 6.8 (CommonJS) is incompatible with ESM NestJS 12 under Jest | Confirmed incompatibility | Tests could not load the app | Replaced by an in-house guard | No (stack unchanged) |
| The password policy missed national-format phone numbers in passwords | Confirmed defect | Weak passwords accepted | Fixed | No |
| MFA attempt cap was per session; re-login reset the budget, and a password login cleared the failure counter while MFA was still pending | Confirmed security defect | Unlimited guessing of the second factor with a stolen password | Fixed: account-level counter and lockout | No |
| Rate limiter waited up to 2 s on Redis when Redis was down ("fail-open" added latency) | Confirmed defect | Every request slowed down during a Redis outage | Fixed: immediate skip and 150 ms cap | No |
| The Dockerfile did not copy the new workspace package manifest, so `--frozen-lockfile` would fail in the image build | Confirmed defect | CI image job would fail | Fixed; image verified in production mode | No |
| The OpenAPI document declared no security, so clients could not tell public routes from protected ones | Confirmed contract defect | Generated clients could not tell which routes need a token | Fixed: root bearer plus explicit public routes | No |
| admin-web: clicking Sign in before React hydrated caused a native GET form submit, which put the **email and password in the URL** | Confirmed security defect (found by the e2e test) | Credentials in browser history and proxy/server logs | Fixed: forms use `method="post"` and submit buttons stay disabled until hydrated. Regression assertion added. | No |
| pnpm 12 silently added policy exceptions (`minimumReleaseAgeExclude`) for two packages published less than a day earlier (`@redocly/cli@2.83.0` in session 3, `@types/react@19.3.1` in session 4). This weakened the supply-chain safeguard without review. | Confirmed (configuration) | Brand-new and possibly compromised package versions could enter unreviewed | Fixed: pinned to the previous releases (2.82.0, plus a 19.3.0 override). The lockfile was re-resolved under the strict policy and **all exceptions removed**; full suite re-run green. Rule: never add exceptions without recording why. | No. Re-adding exceptions would be your call. |
| Rate-limit tests leaked Redis blocks into the next run | Test isolation defect | False test failures | Fixed (identity rows are also cleaned before each run) | No |
| Per-IP auth limit groups users behind the proxy (if `TRUST_PROXY_HOPS` is wrong) and behind carrier CGNAT | Possible risk (R-16) | Legitimate users blocked for 5 min | Recommended: key the auth bucket on IP + identifier | No (tuning). The production value is your call. |
| Prisma 7 lazy WASM loading conflicts with Jest when background loops start | Test-environment issue | Tests only | Documented and handled in `beforeAll` | No |
| `openapi-typescript` 7.13 declares a peer of TypeScript ^5 | Possible risk | Client generation could break on a TS upgrade | Verified working on TS 6; tracked in ADR-0002 | No |
| Refresh-token reuse detection logs out a mobile client that retries after a lost response | Product trade-off | Occasional forced logout on flaky networks | Accepted; single-flight refresh required in the apps | Optional: you may prefer a short grace window (less strict) |

## Not done or not verified

- CI has never run, because there is no GitHub remote.
- The Docker image is about 900 MB (T-FOUND-012).
- admin-web has no production Node runtime yet: Start needs the Nitro adapter, which its docs point to as a nightly build. It is decided with deployment (T-OPS-003). Development and tests run on the Vite server.
- admin-web is English-only for now (Arabic/RTL is T-WEB-010). Token-refresh de-duplication is per process, so several BFF instances need sticky sessions or a shared store.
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

1. T-LEDGER-001 minimal double-entry ledger. The structure is approved and it has no business-rule dependency.
2. Phase 3 groundwork that does not depend on D-022: the PostGIS extension and geo schema (T-GEO-001 without seed values), and the catalog data model.
3. T-FOUND-012 image size.
4. Push to a remote, with your authorization, so CI runs.
