# Progress

_Last updated: 2026-12-22, session 55. Latest handover: [`docs/sessions/2026-12-22-session-55.md`](docs/sessions/2026-12-22-session-55.md); the latest feature work is in [session 54](docs/sessions/2026-12-22-session-54.md)._

**Session 55:** AI assistant instructions audited and shortened, Claude Code deny rules added, and `scripts/check.sh` with a stop hook that runs it in cloud sessions. No application code changed.

**Session 54:** Opus-managed run with Sonnet sessions. Done: finance overview and reports, support tickets with the audit log, the authorization suite and the step-up sweep, merchant couriers with their screens, store and courier reviews, refund and payment case screens, the hold on outgoing provider money, a security self-review with fixes, live order tracking, support tickets in every client, applying to become a courier, cash-order limits, further retention purges, encryption key rotation, an image publishing workflow (never run). Fixed: late processing fees, test isolation and shutdown. The tracker was audited against the code: seven stale rows closed, six added. 157 of 187 tasks done. See the [note](docs/sessions/2026-12-22-session-54.md).

**Session 53:** courier app earnings statements (list, detail, partial payouts, paged lines; exact money from each statement's exponent), the last client of T-SETTLEMENT-004; merchant-web shows a carried-forward statement as carried, not still due. Opus review approve with repairs, all done. Session 52 also merged R10 repairs (PR 21) and R11 party names and the payouts statement filter (PR 22, D-058).

**Session 52:** online payment postings P1–P3 moved into the posting-rule registry, P3m and P12 registered (R9, T-SETTLEMENT-002); admin finance console and merchant statements (R10; T-WEB-005, T-WEB-008 done). 143 of 181 tasks done. New owner questions D-055 to D-057. See [note](docs/sessions/2026-12-19-session-52.md).

**Session 51 (R10):** finance UI: admin-web `/finance` console and merchant-web owner statements view (T-WEB-008, T-WEB-005, T-SETTLEMENT-004 R10), no API change. See [note](docs/sessions/2026-12-19-session-51-r10.md).

**Session 51:** payout provider port, fake adapter, reconciliation, returns and payout fee (R7, T-SETTLEMENT-004); ledger adjustments with four eyes (R8, T-SETTLEMENT-002); both Opus-reviewed and repaired. New owner questions D-046 to D-054. Local gate (GitHub Actions blocked by billing). See [note](docs/sessions/2026-12-19-session-51.md).

**Session 50:** settlement payouts and collections (R6, T-SETTLEMENT-004), cash refunds (S7, T-PAYMENT-004), Stripe webhook verification (T-PAYMENT-007), Prisma drift fix with a `db:drift` check, Redis adapter shutdown fix, retention batching; each financial change Opus-reviewed and repaired. 141 of 181 tasks done (recounted from the task records). GitHub Actions still blocked by billing; local gate. See [note](docs/sessions/2026-12-18-session-50.md).

**Session 49:** customer app test fake updated with `confirmedPayableMinor` and `pendingAmendment`; customer app tests 55/55 again. GitHub Actions still blocked by billing since 2026-12-06. See [note](docs/sessions/2026-12-16-session-49.md).

**Session 48:** Opus-managed run with Sonnet sidebar sessions: online payment design (ADR-0036) and settlement/payout design (ADR-0038); payment aggregate S1 (T-PAYMENT-001), ledger reports (T-SETTLEMENT-001), notification templates (T-NOTIFY-002), lifecycle docs approved (T-REQ-003), deterministic admin e2e suite; D-035 to D-043 approved. Merged after a combined local gate (admin Playwright 23/23). Batch 4: posting-rule registry R1, Stripe test-mode adapter S2, verified webhook inbox S3 (T-PAYMENT-003 done). Batch 5: refunds S4 (T-PAYMENT-004 done), push and device tokens (T-NOTIFY-003 done), settlement R2 and R3. Batch 6: payment reconciliation S5 (T-PAYMENT-005 done) and settlement foundation R4. Batch 7: settlement R5, online orders end to end (S6, card gate kept), T-REQ-003 follow-ups. See [note](docs/sessions/2026-12-11-session-48.md).

**Session 47:** Codex-implemented, Claude-reviewed: per-courier location rate limit (T-DELIVERY-002), payment provider port (T-PAYMENT-002), map capability ports (T-MAPS-001), failed-job review (T-NOTIFY-006), all merged after a local gate (GitHub Actions blocked by billing); T-PAYMENT-006 payment provider registry and T-SETTLEMENT-006 chart of accounts and accounting reports and T-ORDER-008 partial availability (2026-12-10; D-027 open). See [note](docs/sessions/2026-12-09-session-47.md).

**Session 46a:** OpenTelemetry traces, metrics, redaction and error-reporter port, off by default (T-OPS-001, in progress; [observability](docs/observability.md), [note](docs/sessions/2026-12-08-session-46a.md)).

**Session 46b:** courier and customer directories in the console (T-WEB-006, done); see [`docs/sessions/2026-12-08-session-46b.md`](docs/sessions/2026-12-08-session-46b.md).

**Session 45b:** authorization suites for all routes and cross-tenant resources, three holes fixed (T-SEC-001, in progress; [authorization](docs/authorization.md), [note](docs/sessions/2026-12-07-session-45b.md)).

**Session 45a:** Vonage and httpSMS, operator and market chains, provider health, test send (T-NOTIFY-007, in progress); see [`docs/sessions/2026-12-07-session-45a.md`](docs/sessions/2026-12-07-session-45a.md).

**Session 44 (email):** transactional email over SMTP with Mailpit in development (T-NOTIFY-004); no production email provider yet. See [`docs/sessions/2026-12-06-session-44c.md`](docs/sessions/2026-12-06-session-44c.md).

**Session 44d:** scheduled changes for financial policies (T-CONFIG-004, done); see [`docs/sessions/2026-12-06-session-44d.md`](docs/sessions/2026-12-06-session-44d.md).

**Session 44b:** courier location ping purge, legal holds and the Data retention page (T-OPS-006, in progress; [retention](docs/retention.md)).

**Session 44a:** reassignment after pickup with custody transfer and the delivered-later resolution (T-DELIVERY-007, T-WEB-007, done); see [`docs/sessions/2026-12-06-session-44a.md`](docs/sessions/2026-12-06-session-44a.md).

**Session 43:** courier cash exposure breakdown: shared calculation, market default, courier override and remaining headroom on the Courier cash page (T-WEB-015, done).

**Session 42:** courier pay additions: rate-based waiting, failed-delivery and return-trip pay plus manual bonuses with four-eyes approval, recorded only (T-DELIVERY-012, in progress).

**Session 41:** zone-to-zone delivery fees, platform minimum order and the Delivery fees page (T-PRICING-005, in progress: distance fees wait for verified routing).

**Session 40:** manual compensation proposals with a four-eyes decision, API and admin page (T-DELIVERY-014, in progress).

**Session 39:** commission by business category, promotions and the effective-rule view (T-PRICING-004, done). Next: T-PRICING-005.

**Session 37:** more policy scopes (T-CONFIG-005, done, ADR-0028), on `main`; CI passed on 567e3dd (run 47567993273).

**Session 36:** step-up authentication for sensitive actions (T-AUTH-020 done, T-AUTH-018 in progress, ADR-0027).

**Session 35:** verification codes now go through a provider chain (T-NOTIFY-007 first slice, ADR-0026); no real provider yet.

**Session 31:** backup and restore tooling (T-OPS-004, in progress) with a passing local drill; see [`docs/sessions/2026-12-05-session-31.md`](docs/sessions/2026-12-05-session-31.md).

**Session 30:** the delivery address now decides the market through quote and order (T-GEO-012). Session 29 delivered web branding, product pictures and branch coverage (see its note). Counts in `TASKS.md`: 114 of 180 done. The table below was last reviewed in session 28.

**Session 28:** the owner's final decisions are recorded (`docs/open-decisions.md`; brand **Wassel / وصّل**, VPS topologies, MinIO, accounting, compensation, providers, activation, international phones and addresses). The gaps against them are in [`docs/gap-analysis.md`](docs/gap-analysis.md), and the work is re-planned in `TASKS.md` (180 tasks) and `IMPLEMENTATION_PLAN.md`. Built: the delivery PIN per the updated D-025 (6 digits, 30 minutes, re-issue limit, per-market risk rules).

## Current phase

| Phase | Status |
|---|---|
| 0 Requirements & contracts | 3 of 11 tasks done. Approvals recorded (D-001, 002, 003, 013, 014, 016, 017, 018). The state-machine and finance proposals (D-003a, D-005 to D-012) are waiting for you. |
| 1 Foundation | 20 of 20 done. The Dart client (T-FOUND-018) arrived in session 18. The runtime image is 448 MB, down from 908 MB (T-FOUND-012). **CI is green** on GitHub (T-FOUND-013, [first run](https://github.com/MustafaElshaibi/delivery-platform/actions/runs/45509529941)). |
| **2 Identity & access** | **21 of 24 done.** The API is complete per D-002 and D-017. Customer addresses (T-USER-001) and browser sessions (T-AUTH-010) are done. Existing accounts accept merchant invitations with their password and an emailed code (T-AUTH-019, session 27). Step-up authentication (T-AUTH-020) is done (session 36); T-AUTH-018 still needs the money actions. Others remain in TASKS. |
| 9 Applications | **admin-web on the real API:** staff sign-in, mandatory MFA, overview, user lookup with suspend/activate and role management, staff creation, a public password-reset page, and geography screens for cities and service areas (T-WEB-003, T-AUTH-010, staff part of T-WEB-006, T-WEB-011). **merchant-web on the real API (session 11):** invitation acceptance, sign-in, branch status/busy/details/hours/closures, menu and availability, stock counts, owner team page (T-WEB-001, T-WEB-004), order board (T-WEB-002). **Delivery screens (session 14):** admin-web Couriers and Deliveries (T-WEB-013); merchant board courier progress and return confirmation (T-WEB-014). **Mobile foundation (session 18, ADR-0013):** Dart pub workspace, generated Dart client, shared session layer (secure storage, single-flight refresh, typed failures) and shells for both apps; CI `mobile` job. **Customer browse, cart and cash checkout (session 20, T-MOBILE-003 done):** delivery address from the device location, stores, menu with options, server cart, checkout on the server quote with one idempotency key per quote; a real cash order placed from a phone. Customers browse before confirming their phone (owner decision). **Customer app sign-in shell (session 19, T-MOBILE-002 done):** sign-in, registration, phone verification, password reset, Arabic/RTL, redirect gate; verified on a real Android 14 phone against the local API (registration, SMS code, confirmation, sign-out, sign-in, wrong password). The CI Android job ran out of runner disk; the fix runs on the next push. |
| **6 Dispatch & delivery** | **Mostly done for platform couriers (session 13):** courier onboarding, availability and location; deliveries at acceptance; dispatch with sequential offers, expiry and escalation; atomic acceptance; pickup, handover with cash collection and discrepancies; failed deliveries with incidents and resolution. Ledger engine done earlier. Operations can assign escalated deliveries manually. Courier pay (T-DELIVERY-010) and custody postings (T-PAY-CASH-003) done in session 24; **delivery confirmation PIN done in session 25 (T-DELIVERY-009, ADR-0018), off until a market sets a cash threshold**. Merchant couriers done in session 54 (T-DELIVERY-011). Remaining: extra pay types (T-DELIVERY-012), location retention and post-pickup reassignment. |
| **3 Merchants & catalog** | **Mostly done (session 10):** geography and markets, merchants and branches (hours, closures, busy mode, open-now), scoped memberships and invitations, catalog (variants, options, availability), tracked inventory with safe reservations; admin-web merchant onboarding. Merchant-web screens done (session 11). Public browse done (session 12). Remaining: product images (storage). |
| **4 Cart, pricing, orders** | **Mostly done (session 12):** money rules (D-003a), versioned delivery-fee and commission rules, one-store cart, server-computed cash quotes, idempotent cash orders with immutable snapshots, reservations, cash obligation, history and outbox events; customer cancel; acceptance deadline (job + sweep); D-021 verified phone and active-order limit. Staff cancellation before pickup with the release/write-off choice done in session 26 (ADR-0019). Remaining: no-show review, online payments (D-018a) and their refunds. |
| **5 Merchant ops** | **Mostly done (sessions 12–13, 24):** order list, detail and accept/reject/prepare/ready API; merchant-web order board. **Live updates (session 24, ADR-0014):** Socket.IO gateway with server-assigned rooms and single-use web tickets, outbox-driven events from the worker through Redis, a new-order chime on the board (T-RT-001, T-RT-002, T-WEB-002). Admin order monitor done in session 26. Remaining: partial availability (D-015). |
| **Business policies (session 15)** | **Database-backed and dashboard-managed (DC-001, ADR-0012):** dispatch radii (3/5/8 km), timing (10-min lead time), escalation, order acceptance, quote validity, D-021 limits (5 completed orders), invitation validity (24 h), unreachable-customer rule and the courier cash limit (market default, courier override) live in `policy_revisions`; admin-web Policies and Courier cash pages; Finance records cash handovers. Sessions are scoped to their application (DC-002). |
| **7 Notifications** | **In-app records (session 24, ADR-0015, T-NOTIFY-001):** written from outbox events exactly once, per application, with `/me/notifications` and a live `notification.created`. Remaining: push (T-NOTIFY-003, needs a Firebase project), templates, SMS/WhatsApp providers, failed-job tooling. |
| 8, 10 | Not started. Provider work is unblocked (D-018a Stripe test mode, D-019 SMS/WhatsApp, D-020 maps). |

Counts are computed from [`TASKS.md`](TASKS.md): 181 tasks in total; 119 done, 2 in review, 15 in progress, 26 blocked and 19 todo (the old summary said 161 while the rows held 165; it is now generated from the rows). Someone who already has an account can accept a merchant invitation with their password and a code sent to the invited email, and every invitation is re-checked when accepted (T-AUTH-019, session 27; needs an email provider for production). Support can find any order and cancel it before pickup, with the delivery, stock and cash handled in one step (T-ORDER-005, T-WEB-003, session 26). The delivery confirmation PIN (D-025) is built: the customer asks for a code, the courier enters it, and support has an audited fallback (T-DELIVERY-009, session 25). The courier app has a notifications screen, and support's confirmation reaches the courier at once (session 25). Courier cash is reconciled daily, and shortages are settled only after a second person approves (T-SETTLEMENT-003, session 24). Cash deliveries, courier pay and cash handovers are recorded in the ledger since session 24 (T-PAY-CASH-003; development posting rules, not reviewed by an accountant). The merchant portal and the admin console are Arabic and right to left by default since session 24 (T-WEB-012, T-WEB-010). Couriers see their pay on each offer and it is fixed at acceptance (T-DELIVERY-010, session 24; the later pay strategies are the new T-DELIVERY-012). (Phase 9 had been counted as 18; it has 19 rows.)

## Implemented and verified

| Area | Evidence |
|---|---|
| Live updates (session 24): Socket.IO at `/api/v1/socket`, auth before accept (token or single-use ticket), rooms by the server, 5 sockets per user, disconnect on revocation; worker fan-out from the outbox; merchant board, courier app and customer app refetch on events and on reconnect | `realtime.int-spec.ts` (9), `routing.spec.ts` (9), merchant Playwright (badge reaches "Live"), `live_test.dart` (6), `live_order_test.dart` (3), mobile-core `realtime_test.dart` (5) |
| Platform: HTTP pipeline, config, logging, health, outbox (at-least-once, fenced), idempotency (fenced, atomic with the business transaction), audit log (runtime role cannot tamper) | Unit, e2e and integration suites |
| Restricted runtime DB role; migrations run as the owner | `platform-data.int-spec.ts` (all tests run as the runtime role) |
| Identity: register, login, refresh rotation with reuse detection, logout, sessions, lockout | `identity.int-spec.ts` |
| OTP verification, password reset and change, phone/email change, with limits in the DB | `identity.int-spec.ts` |
| Admin MFA (TOTP, recovery codes, replay and attempt limits); staff must enroll | `identity.int-spec.ts` |
| RBAC with permissions; escalation rules; suspension takes effect on the next request | `identity.int-spec.ts` |
| First-admin bootstrap CLI and secrets generator | Run against the dev DB: created, refused a second run, refused when the password is missing |
| Rate limiting (Redis): general traffic fails open; **auth routes keep a bounded in-process limit when Redis is down**, and are limited per IP and per hashed identifier (session 10) | 429 and `Retry-After` integration test; `rate-limit.spec.ts` Redis-down tests |
| Merchants: onboarding states, branches in the merchant market, hours/closures/busy/open-now, scoped memberships (404 outside scope), one-time invitations, last-owner rule, derived MERCHANT role for merchant web | `merchants.int-spec.ts` (6), `merchant-rules.spec.ts` (8), Playwright journey 3 |
| Catalog and inventory: variants/options with server rules, availability, soft delete; tracked stock with conditional reservations (8 concurrent → 1 winner), append-only movements | `catalog-inventory.int-spec.ts` (4) |
| Markets (settlement regimes, D-004): currencies, markets, cities in a market; ledger accounts and transactions carry the market and the database refuses mixing markets | `ledger.int-spec.ts`, `geo.int-spec.ts`; Playwright journey 3 |
| Customer addresses: owner-only CRUD, soft delete, one default under concurrency, limit 20, pin and phone validation, snapshot contract for ordering | `addresses.int-spec.ts` (7 tests) |
| Cities and service areas: PostGIS in its own schema, admin API (`geo.manage`, audited), validated GeoJSON boundaries, smallest-covering-area lookup | `geo-rules.spec.ts` (7 unit tests); `geo.int-spec.ts` (7 tests: point-in-polygon, swapped lat/lng, inactive areas and cities, overlaps, invalid shapes in app and DB, GiST index used) |
| Ledger engine: accounts, balanced postings, idempotent replay (also under concurrency), single reversal, signed balances, multi-currency. The database rejects unbalanced transactions, appends to committed transactions, forged `created_txid`, currency mismatches, and any update/delete/truncate (runtime role by privilege, every role by trigger; only owner DDL, i.e. a migration, can disable the triggers). | `posting-rules.spec.ts` (14 unit tests); `ledger.int-spec.ts` (17 tests, including raw-SQL bypass attempts) |
| admin-web geography: cities (create, activate/deactivate) and service areas (paste GeoJSON incl. geojson.io exports, outline preview, activate/deactivate, replace boundary); API errors shown with the PostGIS reason | Vitest `geojson.test.ts` (4); Playwright journey 3 as Operations; 3 runs green |
| admin-web staff management: create staff (permission-gated), grant/revoke roles, password reset with emailed code; `/me` returns server-computed permissions | Playwright journey 2: create OPS_ADMIN → code via the real worker → set password → MFA → least privilege; 3 runs green |
| admin-web BFF: sealed HttpOnly SameSite=Strict session cookie, CSRF middleware, server-side token refresh with de-duplication; no tokens or secrets in the browser bundle | 6 Vitest unit tests; Playwright journey (real API and test DB) passed 3 times in a row; build output checked |
| merchant-web: invitation (code from URL fragment, single use), owner and staff journeys with capability-gated controls, hours in the branch time zone with midnight = 24:00, exact money entry from the market currency exponent, stock counts, CSRF refusal, member removal ends portal access | Vitest 18 (money, time zone, hours, session cookie); Playwright 2 journeys; 9 of 10 local runs green (one unexplained failure, see the session-11 note) |
| Money (D-003a): bigint minor units, 10^15 cap, currency and market mismatch errors, half-up rates, largest-remainder allocation, cash rounding line | money.spec.ts (12, every worked example) |
| Pricing rules: versioned, scope precedence, immutable in PostgreSQL, no fixtures in production | rule-selection.spec.ts (7), pricing.int-spec.ts (7) |
| Public browse; cart; quotes with every component, rule versions and market; QUOTE_CHANGED re-check | browse (4), quote.spec (6), cart-quote (5) |
| Cash orders: idempotent placement, snapshot, reservation, cash obligation, history, outbox event; D-021; DB guards on transitions and snapshots | orders.int-spec.ts (6, incl. parallel cash orders and the last grocery unit) |
| Order lifecycle: cancel, merchant accept/reject/progress, D-006 expiry (delayed job + sweep), accept vs expiry race | order-state.spec.ts (26), order-lifecycle.int-spec.ts (6) |
| OpenAPI lint plus typed TypeScript client (`@dp/api-client`) | `pnpm openapi:lint` valid; client builds and contract check compiles |
| Dart client and mobile session layer: generated client analyses clean; one refresh for concurrent 401s, stored before retries; refused refresh ends the session without retry; no refresh for public routes; request IDs; typed failures; per-app secure storage | `pnpm mobile:analyze` (4 packages clean), `pnpm mobile:test`: mobile-core 28 (session_test 23, contract_test 5; the single-flight tests fail when the guard is removed), app shells 1 + 1 |

**Tests (2026-11-26, end of session 18):** API unit 132/132, e2e 13/13, integration 152/152; admin-web unit 12/12 and Playwright 4/4; merchant-web unit 18/18 and Playwright 4/4, all against real PostgreSQL/PostGIS and Redis (integration and Playwright from session 17; session 18 changed only an OpenAPI decorator and reran API unit and e2e, typecheck and OpenAPI lint). Mobile (session 19): mobile-core 28/28, customer app 19/19, courier app 1/1.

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

### Found in session 7

| Issue | Type | Impact | Status | Approval needed? |
|---|---|---|---|---|
| Prisma cannot see a `NULLS NOT DISTINCT` unique index; a drift probe showed the next migration would rename or drop the platform-account uniqueness index | Confirmed (tooling) | Platform ledger accounts could later be duplicated silently | Fixed in migration `ledger_guards`: ordinary unique in the schema plus a partial unique index. Drift probe now empty. | No |
| `created_txid` (the append guard's anchor) was only a column default, so a caller could forge it and append entries to a committed ledger transaction later | Confirmed defect (found in review before release) | Books could become unbalanced without an error | Fixed: trigger always stamps it, and the balance check also runs per entry insert. Both tested. | No |

### Found in session 8

| Issue | Type | Impact | Status | Approval needed? |
|---|---|---|---|---|
| The session-7 doc script used `String.replace` with a replacement containing `` $` ``, which duplicated half of `docs/database-erd.md` inside the ledger row | Confirmed (documentation) | ERD unreadable in one place | Fixed (commit f004d2b); scripts now use literal replacement | No |
| Prisma would drop the GiST index on `service_areas.boundary` in the next migration unless it is declared in the schema | Confirmed (tooling) | Point lookups would silently become sequential scans | Fixed: index declared with `type: Gist`; drift probe empty | No |
| CI would have failed on the first run: the CI PostGIS service pre-installs PostGIS into `public` of `POSTGRES_DB` (`delivery_test`), so `geo_core` could not create it in `extensions` | Confirmed defect (reproduced: P3018 / 42704 in a CI-like container) | CI pipeline broken | Fixed: the CI service starts with `postgres`, and the provisioning step creates an empty `delivery_test`. Reproduced the fix: all migrations apply. | No |
| A time zone in the wrong letter case (`asia/aden`) passed the Node check but failed the database trigger, so city create/update returned 500 | Confirmed defect | Admin saw a server error instead of a clear 400 | Fixed: the name is checked against `pg_timezone_names` in the transaction; regression test added | No |
| The 10 000-position boundary cap (ADR-0010) was unreachable: the API rejected JSON bodies over 100 kB, i.e. about 2 500–4 500 positions | Confirmed defect (session 9) | Detailed real-world areas would fail with 413 | Fixed: geo routes accept up to 512 kB, all other routes keep 100 kB; tested at API level and through the console (5 000 points ≈ 190 kB) | No |
| `prisma migrate dev` waits forever on an interactive prompt when it sees drift, which hung two commands | Tooling behaviour | Wasted time; held the migration lock | Probes now run with stdin closed and a timeout (ADR-0010) | No |

## Not done or not verified

- The code is in the private repository `MustafaElshaibi/delivery-platform` (pushed 2026-11-25 with the owner's authorization). The first CI run was fully green ([run 45509529941](https://github.com/MustafaElshaibi/delivery-platform/actions/runs/45509529941)).
- The dependency audit's one finding (`effect` ≤3.22.0 via `@prisma/config`, GHSA-7589-6fvf-x4pw) is fixed with a scoped override to 3.22.5 (ADR-0002). `pnpm audit --prod` now reports no known vulnerabilities. Remove the override once Prisma ships a patched `effect`.
- admin-web and merchant-web have a production runtime since session 28 (srvx, ADR-0021); deployment files for topologies A and B were tried locally only (no VPS yet).
- admin-web is English-only for now (Arabic/RTL is T-WEB-010). Token-refresh de-duplication is per process, so several BFF instances need sticky sessions or a shared store.
- merchant-web shares admin-web's limits: per-process refresh de-duplication. Its BFF code is a copy of admin-web's, so security fixes must be applied to both until a shared package exists.
- Existing-account invitations (T-AUTH-019) send their code by email; no email provider is chosen, so this works in development and tests only.
- Market isolation is built (session 16), API only: no customer app exists yet to show the market chooser. A branch serves every active area of its city (branch zones: T-GEO-008). Countries, regions and market activation readiness exist (session 17); per-country phone and address rules are T-GEO-009. `pnpm db:seed` prepares the Aden market for development.
- Recent authentication (step-up) for sensitive admin changes is not built (T-AUTH-020). The admin pages are English only (T-WEB-010).
- Policies not yet moved: payment methods per market, cancellation and compensation, PIN enforcement, no-show thresholds, settlement and remittance schedules, payouts (T-CONFIG-003). Session lifetimes stay environment settings (security floors).
- The Socket.IO auth consumer (T-RT-001) is not built.
- No real SMS or email provider (D-019): production OTP is impossible by design until then.

## Decisions needed from you

Session 10 approved the business policies for Phases 3–8 (see the approval log in [`docs/open-decisions.md`](docs/open-decisions.md)). What remains open does **not** block development:

1. Commercial amounts, entered in the dashboard: commission percentages, delivery prices, courier payouts, market cash limits, compensation rates. Until a market has a cash limit, its cash deliveries are not dispatched.
2. Accounting review of the chart of accounts and posting rules before real money (D-012, D-013).
3. Legal confirmation of retention periods (D-023).
4. Provider activation: Stripe account eligibility and the marketplace settlement model (D-018a); SMS/WhatsApp delivery tests on Yemeni networks (D-019); **an email provider** (invitation codes, email verification and staff password resets need one); map provider accounts (D-020); hosting (D-026); an off-site backup store (D-024).
## Next recommended tasks

Session 38: T-CONFIG-003 started (payment methods per market, [note](docs/sessions/2026-12-06-session-38.md)); the no-show review (T-ORDER-009) is built. T-MERCHANT-005/006 and T-GEO-010 below are merged (PR 6).

0. **Communication providers (T-NOTIFY-007, in progress):** admin API, page and Twilio adapter built; next the other adapters and email (T-NOTIFY-004), and a real delivery test with the owner's account.\n1. **T-CONFIG-003:** continue (started in session 38). **T-OPS-006** (retention jobs) is also open. Step-up authentication (T-AUTH-018/020, session 36, ADR-0027) is built; later money actions must use it.
2. **T-OPS-004 (remaining):** a drill against a real off-site store and server, and alert delivery (needs the owner's store choice).
3. **Owner:** application IDs and logo files (T-BRAND-003); see "Still open" in `docs/open-decisions.md`.

Found in session 31 (not fixed): the PostgreSQL healthcheck can pass on the temporary server of a first start, and `deploy-vps.md` runs `migrate` right after `up -d postgres`.
