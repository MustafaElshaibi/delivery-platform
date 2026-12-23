# Implementation Plan

This document turns [`delivery_platform_final_technical_plan.md`](delivery_platform_final_technical_plan.md) ("the plan") into a dependency-aware roadmap. The phases follow plan §24. Task IDs refer to [`TASKS.md`](TASKS.md), the authoritative tracker. Decisions marked `D-xxx` are open items in [`docs/open-decisions.md`](docs/open-decisions.md). Work that depends on them waits until they are approved.

## Guiding approach

- **Vertical slices.** Each feature goes from the database through the API and contract to a UI before the next one starts (plan §24 Phase 9 principle). The first full slice follows the plan's closing directive: customer creates order, store accepts, courier is assigned, delivery is completed.
- **Decision-neutral work first.** When a decision blocks a phase, independent foundation work continues.
- **A phase is complete only when** its acceptance criteria are verified by tests or operational evidence. Writing documentation does not count as completing a feature.

## Phase dependency graph

```mermaid
flowchart LR
  P0[P0 Requirements & contracts] --> P1[P1 Foundation<br/>+ Outbox/BullMQ core D-001]
  P1 --> P2[P2 Identity & access]
  P2 --> P3[P3 Merchants, stores, catalog]
  P3 --> P4[P4 Cart, pricing, orders]
  P4 --> P5[P5 Merchant ops]
  P5 --> P6[P6 Dispatch & delivery]
  P1 --> P7[P7 Notification channels]
  P4 --> P8[P8 Payments & settlements]
  P6 --> P8
  P2 -.slices.-> P9[P9 Apps: web + Flutter]
  P5 -.slices.-> P9
  P6 -.slices.-> P9
  P8 --> P10[P10 Perf, security, pilot]
  P9 --> P10
```

### Changes to the original sequence (proposed in D-001, TR-A01)

| Change | Reason |
|---|---|
| Outbox table, relay, BullMQ connection, and job conventions move from Phase 7 to Phase 1 | Phase 4 writes outbox records (§10.6). Phase 5 needs live events. Phase 6 needs delayed offer-expiry jobs. |
| Socket.IO gateway core moves into Phase 5 | Phase 5's acceptance criteria require live merchant updates |
| The Money value object and allocation helpers are built at the start of Phase 4 | Order snapshots must store final monetary fields |
| Order snapshot fields for settlement inputs (commission rule, fee owner) are added in Phase 4 | Historical orders must remain settleable (TR-A14) |
| UI slices start in Phase 5 (merchant web) and Phase 6 (courier app) instead of all waiting for Phase 9 | Follows the plan's vertical-slice principle |
| **Session 10:** all business-policy gates for Phases 3–6 approved (D-003a … D-025, see `docs/open-decisions.md`). Markets (settlement regimes) added to Phase 3 (T-MARKET-001); merchant invitations (T-MERCHANT-004); cash-order abuse limits (T-ORDER-009); delivery PIN (T-DELIVERY-009); bounded auth rate limiting (T-SEC-005) and session defaults (T-AUTH-017) | Owner approvals in the session 10 brief. Remaining gates are commercial values, accounting/legal review and provider selection, none of which blocks development. |
| **Session 2:** Phase 4 gets the cash payment obligation (T-PAY-CASH-001), the money rules (T-PRICING-001, D-003a) and immutable price and settlement-input snapshots | A cash order must create its financial obligation atomically. Financial integrity must not wait for Phase 8. |
| **Session 2:** the minimal ledger (T-LEDGER-001), cash collection (T-PAY-CASH-002) and custody postings per delivery mode (T-PAY-CASH-003) move to Phase 6 | Completing a cash delivery creates a liability (courier custody, or a merchant receivable for commission). It must be posted at that moment. D-013 approved the structure. |
| **Session 2:** Phase 8 keeps settlements, remittance verification, refunds, online provider sandbox and reconciliation | These build on balances that already exist |
| **Session 15:** business policies become database-backed and dashboard-managed (DC-001, ADR-0012) as a cross-cutting track; owner decisions D-004 (Aden launch, GCC-ready hierarchy), D-008, D-011, D-012, D-018a (cash + Stripe test mode), D-019 (Twilio, Vonage, httpSMS, WhatsApp), D-020, D-021, D-022 and DC-002/DC-003 unblock Phase 7 and 8 provider work (T-PAYMENT-006/007, T-NOTIFY-007, T-MAPS-001) and add market isolation (T-GEO-006) and the country hierarchy (T-GEO-005) | Owner brief of session 15 |
| **Session 3:** MinIO and Mailpit containers move from T-FOUND-011 to T-CATALOG-003 and T-NOTIFY-004 | They are added when the first feature needs them |

---

## Amendments approved in session 28 (2026-11-29)

The owner's session-28 decisions (recorded in [`docs/open-decisions.md`](docs/open-decisions.md)) do not restart any phase. They add work and fix its order. The gaps are listed in [`docs/gap-analysis.md`](docs/gap-analysis.md). Work proceeds in vertical slices, in this dependency order:

1. **Configuration:**
   - more policy scopes and effective values (T-CONFIG-005);
   - the remaining policies (T-CONFIG-003).
2. **Financial policy:**
   - commission by category and promotions (T-PRICING-004);
   - delivery-fee strategies (T-PRICING-005);
   - courier pay additions (T-DELIVERY-012);
   - the cash exposure view (T-WEB-015).
3. **Incidents and compensation** (T-DELIVERY-014).
4. **Delivery PIN:** defaults and risk rules (T-DELIVERY-013).
5. **Branch coverage** (T-GEO-008), then **market context through checkout** (T-GEO-012).
6. **Activation by SUPER_ADMIN** behind the readiness checks (T-GEO-011).
7. **International phones and typed addresses** (T-GEO-009).
8. **Storage and branding:**
   - MinIO storage (T-STORAGE-001), which unblocks product images, documents and evidence;
   - **Wassel branding** (T-BRAND-001…003).
9. **Providers:**
   - email (T-NOTIFY-004);
   - SMS and WhatsApp routing (T-NOTIFY-007);
   - payments (T-PAYMENT-006/007);
   - maps (T-GEO-010).
10. **Deployment and operations:**
    - single-VPS deployment, then separated data and storage servers (T-OPS-010, T-OPS-005);
    - backups and restore drills (T-OPS-004);
    - monitoring (T-OPS-001/002);
    - retention (T-OPS-006).
11. **Applications and acceptance:** the remaining customer, courier, merchant and admin features, then the MVP acceptance criteria.

Nothing is bought, deployed, published or switched to real money without the owner's authorization. Commercial values stay dashboard configuration, with marked development fixtures.

## Phase 0: Requirements and contracts (P0)

- **Objectives:** Remove contradictions, settle the state machines, ownership, and money rules, and select the identity approach.
- **Requirements:** Plan §24 Phase 0 and §26.
- **Dependencies:** None.
- **Tasks:**
  - T-REQ-001 to T-REQ-008
  - T-INT-001 to T-INT-003, which are provider research and need commercial outreach by the owner
- **DB / API / UI:** Documentation only. Covers the ERD draft, the API index, and the event catalog.
- **Security:** Threat model draft in `docs/security.md`.
- **Tests:** None.
- **Acceptance:** No conflicting rules remain in the order, payment, or resource-ownership lifecycles. Every D-001 to D-015 decision is `APPROVED` or explicitly deferred.
- **Definition of Done:** Review published, decisions recorded, owner approvals logged in `open-decisions.md`.
- **Blockers:** Owner decisions D-002 through D-015.

## Phase 1: Repository and infrastructure foundation (P0)

- **Objectives:** A new developer can clone the repo, follow the README, and run the API, worker, database, and tests.
- **Dependencies:** None (decision-neutral).
- **Tasks:** T-FOUND-001 to T-FOUND-020.
- **DB changes:**
  - Extensions `postgis`, `pgcrypto`, `citext`
  - Tables `outbox_messages`, `idempotency_records`, `audit_logs`, `processed_messages`
  - No business tables, because those depend on the auth and state-machine decisions
- **API:**
  - `/api/v1` prefix
  - `GET /health/live` and `GET /health/ready`
  - Standard envelopes and error codes
  - OpenAPI export
  - Swagger UI outside production
- **Infra:**
  - Docker Compose: PostGIS, Redis with AOF and password, MinIO, Mailpit, all bound to 127.0.0.1
  - Separate test database
  - Multi-stage non-root Dockerfile
  - GitHub Actions CI
- **Security:**
  - Environment validation that fails fast on startup
  - Secrets only in `.env`, which is git-ignored
  - Helmet security headers, a CORS allow-list, and a body size limit
  - Pino redaction of authorization headers, cookies, and token/password fields
- **Tests:**
  - Unit: error mapping and config validation
  - E2E with Supertest: health, 404 envelope, validation envelope, request-ID propagation
  - Integration against real PostgreSQL: outbox write and claim with `SKIP LOCKED`, and relay idempotency
- **Acceptance:** `pnpm install`, `pnpm infra:up`, `pnpm db:migrate`, `pnpm test`, `pnpm build`, and `pnpm dev` all work on a clean machine. CI is green.
- **Definition of Done:** All of the above, plus the README and runbook for local development.

## Phase 2: Identity and access (P0)

> **Status (session 3):** the API is implemented and tested per D-002 and D-017 ([ADR-0006](docs/adr/0006-identity-and-sessions.md)). Remaining items:
> - T-AUTH-006 merchant memberships (needs Phase 3 merchants)
> - T-AUTH-010 BFF cookies and CSRF (built with the web apps)
> - T-AUTH-016 real OTP provider (D-019)
> - T-USER-001 addresses

- **Objectives:** Login, logout, refresh, session revocation, RBAC, ownership checks, and an audit trail.
- **Dependencies:** D-002 and D-017.
- **Tasks:** T-AUTH-001 to T-AUTH-010, T-USER-001, T-SEC-001.
- **DB changes:** `users`, `user_sessions`, `otp_challenges`, `roles`, `user_roles`, `merchant_members`, `addresses`.
- **API:**
  - `/auth/*` (register, login, refresh, logout, otp)
  - `/me`, `/me/sessions`, `/me/addresses`
  - Admin user management
- **Web:** The TanStack Start BFF session (HttpOnly cookie) and a socket-ticket endpoint.
- **Mobile:** Secure token storage and a refresh interceptor that avoids refresh loops.
- **Security:**
  - Argon2id password hashing
  - Refresh-token rotation with reuse detection
  - Login and OTP rate limiting that does not reveal whether an account exists
  - Suspension revokes access immediately (TR-A03)
- **Tests:**
  - Role-boundary and cross-tenant tests (plan §21.2 #6–7)
  - Refresh reuse invalidates the whole session family
  - Suspended users are rejected within the cache TTL
- **Acceptance:** Plan §24 Phase 2: tests prove users cannot cross role or resource boundaries.

## Phase 3: Merchants, stores, and catalog (P0)

- **Dependencies:** Phase 2. Decisions D-004, D-010, D-014, D-022 approved (session 10).
- **Tasks:** T-GEO-001 (done), T-MARKET-001, T-AUTH-006, T-MERCHANT-001 to T-MERCHANT-005, T-CATALOG-001 to T-CATALOG-004, T-INVENTORY-001 and T-INVENTORY-002, T-WEB-004 and the admin merchant screens of T-WEB-006.
- **DB changes:**
  - Geography: `markets` (settlement regime: currency, cash rounding), `cities`, `service_areas` (geography polygons)
  - Merchants and branches: `merchants` (organisation, onboarding status), `stores` (branch: geography point, delivery mode, prep time, inventory mode, busy mode), `store_hours`, `store_closures`, `merchant_members` (merchant + optional branch scope), `merchant_invitations` (hashed one-time tokens)
  - Catalog: `categories`, `products`, `product_variants`, `product_option_groups`, `product_options`, `product_images`
  - Inventory: `inventory_items`, `inventory_movements`, `inventory_reservations`
  - Hand-written SQL for GiST indexes and CHECK constraints
- **API:**
  - Admin merchants and stores CRUD
  - Merchant catalog CRUD
  - Public `GET /stores` (filtered by service area containing the address point), `/stores/:id`, `/stores/:id/products`, `/products/:id`
  - Presigned upload URLs for images
- **UI slice:** Merchant-web catalog screens (T-WEB-004) once T-WEB-001 exists.
- **Tests:**
  - Store visibility by service area and open hours, including overnight hours and the Asia/Aden timezone
  - A merchant cannot edit another merchant's product
  - Concurrent reservation of the last unit: exactly one succeeds
- **Acceptance:** Plan §24 Phase 3.

## Phase 4: Cart, pricing, and orders (P0)

- **Dependencies:** Phase 3. Decisions D-003a, D-005, D-006, D-007, D-011, D-015, D-016, D-021 approved.
- **Tasks:** T-PRICING-001 to T-PRICING-003, T-CART-001, T-ORDER-001 to T-ORDER-006, T-SEC-002.
- **DB changes:**
  - `carts`, `cart_items`, `price_quotes`
  - `orders`, which includes the address snapshot, settlement-input snapshot, market, `acceptance_deadline` and cash rounding
  - `order_revisions`, `order_amendments` (D-015)
  - `order_items`, `order_item_options`, `order_status_history`
  - Partial unique indexes and an immutability trigger on history
- **API:**
  - `/cart`
  - `/checkout/quote`
  - `POST /orders` with `Idempotency-Key`
  - `/orders`, `/orders/:id`, `/orders/:id/cancel`, `/orders/:id/status-history`
- **Events (outbox):** `order.created`, `order.status_changed`, `order.cancelled`.
- **Tests:**
  - Unit: the state machine
  - Duplicate `Idempotency-Key`, including the same key sent with a different body
  - Concurrent checkout of the last unit
  - Server recomputes totals and ignores client totals
  - Snapshot is unaffected by later catalog edits
- **Acceptance:** Plan §24 Phase 4: a test cash order can be created, orders are never duplicated, and inventory stays consistent under concurrency.

## Phase 5: Merchant operations (P0)

- **Dependencies:** Phase 4 (D-006, D-015 approved).
- **Tasks:** T-ORDER-007 and T-ORDER-008, T-RT-001 and T-RT-002, T-WEB-001 to T-WEB-003.
- **API:**
  - `/merchant/orders` and the accept, reject, start-preparing, and ready actions
  - Admin order monitor
- **Realtime:** Socket.IO gateway, handshake auth, server-assigned rooms, outbox-driven emits.
- **UI slice:** Merchant-web live order board and admin-web order monitor, both connected to the real API.
- **Tests:**
  - Invalid transitions return `409 ORDER_STATE_CONFLICT`
  - Staff from another store are rejected
  - Room authorization
  - The client resyncs over REST after reconnecting
- **Acceptance:** A complete flow from customer order creation to ready-for-pickup.

## Phase 6: Dispatch and delivery (P0/P1)

- **Dependencies:** Phase 5 (D-008, D-009, D-012, D-014, D-023, D-025 approved).
- **Tasks:** T-DELIVERY-001 to T-DELIVERY-008, T-SEC-003. Courier app slices: T-MOBILE-005 and T-MOBILE-006.
- **DB changes:**
  - `courier_profiles`, `courier_store_memberships`
  - `deliveries`, `delivery_offers`, `delivery_status_history`
  - `courier_locations` (latest) and `location_pings` (retained per D-023)
  - `proof_of_delivery`, `delivery_confirmations` (hashed PIN, D-025), `delivery_incidents` (D-009), `delivery_assignments` and custody transfers
- **API:** The courier endpoints in plan §11.3, plus reject, en-route, cash-collected, and active-delivery; admin manual dispatch.
- **Jobs:** Offer expiry (delayed job plus a database sweeper), escalation to the admin queue.
- **Tests:**
  - Concurrent accepts: exactly one wins
  - An expired offer is rejected
  - Reassignment preserves offer history
  - Courier actions check the expected current state
- **Acceptance:** An order can be completed through delivery, with correct order, delivery, and courier records.

## Phase 7: Notification channels (P1)

The core outbox and BullMQ work was moved to Phase 1 under D-001.

- **Dependencies:** Phase 1 and D-019. Can run in parallel with Phases 3–6 after Phase 2.
- **Tasks:** T-NOTIFY-001 to T-NOTIFY-006.
- **DB changes:** `notifications`, `notification_deliveries`, `device_tokens`, `notification_templates`.
- **Tests:**
  - A push provider failure leaves the order intact and the job retries
  - Restarting the worker resumes processing with no duplicate sends
- **Acceptance:** Plan §24 Phase 7.

## Phase 8: Payments and settlements (P1)

- **Dependencies:** Phases 4 and 6 (D-011, D-012, D-013, D-017b, D-018 approved; D-018a provider deferred).
- **Tasks:** T-PAYMENT-001 to T-PAYMENT-005, T-SETTLEMENT-001 to T-SETTLEMENT-005.
- **DB changes:**
  - `payments`, `payment_events` (unique on provider event ID), `refunds`
  - `ledger_accounts`, `ledger_transactions`, `ledger_entries` (balanced, immutable)
  - `cash_collections`, `cash_discrepancies`, `settlements`, `settlement_items`, `payouts` (four-eyes, D-017b)
- **Tests:**
  - Duplicate and out-of-order webhooks
  - Success arriving after expiry triggers an automatic refund
  - Partial refunds post ledger reversals
  - The ledger balances for every transaction
  - Cash shortages require a reason and an approver
- **Acceptance:** Plan §24 Phase 8. Online payment stays sandbox-only until D-018 is resolved.

## Phase 9: Applications (runs alongside the backend phases)

- **Web:** T-WEB-001 to T-WEB-009.
- **Flutter:** T-MOBILE-001 to T-MOBILE-007.
- **Other:** T-SUPPORT-001, T-REVIEW-001, T-E2E-001.
- **Mobile foundation (session 18):** Flutter 3.50.1 is installed. The Dart client, pub workspace, session layer and both app shells exist (ADR-0013). There is no Android SDK yet, so device builds and real-device tests (T-MOBILE-007) wait for one.
- **Rule:** No screen counts as done until it uses the generated client against the real API.

## Phase 10: Performance, security, and pilot (P0 before production)

- **Tasks:** T-OPS-001 to T-OPS-009, T-SEC-004.
- **Acceptance:** Every item on the plan §25 checklist has evidence (mapped in [`docs/requirements-traceability.md`](docs/requirements-traceability.md)).

## Phase 11: Growth, any kind of store (approved 2026-12-23)

- **Goal:** the owner adds any kind of store without code, and customers find it by category and search. Scope and order: [`docs/growth-plan.md`](docs/growth-plan.md).
- **Depends on:** Phases 3 to 9. It does not delay the pilot: Phase 10 still decides when the platform may launch.
- **Exit criteria:** a kind that did not exist in code is created in the admin console, switched on in a market, and serves a delivered and settled order.
