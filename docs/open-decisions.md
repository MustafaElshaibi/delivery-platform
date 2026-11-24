# Open Decisions Register

Decisions that need the product owner's approval. Nothing here is implemented as a final business rule until its status is **APPROVED**. Until then, code that depends on a decision is either not started (`BLOCKED` in [`TASKS.md`](../TASKS.md)) or built behind configuration with no hard-coded business values.

Status values: `OPEN` · `APPROVED` · `REJECTED` · `SUPERSEDED`. Findings referenced as `TR-xxx` are in [`technical-review.md`](technical-review.md).

## Priority 1: needed before the phases they block

### D-001 Move the Outbox and worker foundation into Phase 1
- **Status:** OPEN · **Blocks:** nothing yet. The infrastructure is decision-neutral and is being built now as T-FOUND-008 and T-FOUND-009.
- **Finding:** TR-A01.
- **Options:**
  - (A) Move the Outbox table, relay, BullMQ wiring and retry conventions into Phase 1. Phase 7 keeps the notification channels.
  - (B) Keep the original order.
- **Recommendation:** A. Phases 4–6 depend on reliable events and delayed jobs, and building them first costs nothing extra.
- **Note:** The infrastructure is being built in Phase 1 now because it involves no business rule and is easily reversible. If you reject A, it stays unused until Phase 7.

### D-002 Identity and authentication architecture
- **Status:** OPEN · **Blocks:** all of Phase 2 (T-AUTH-*), all web and mobile login, and the Socket.IO auth.
- **Finding:** TR-A02, TR-A03, TR-A20.
- **Options:**
  - (A) **In-app auth in NestJS** using vetted libraries:
    - Argon2id password hashing.
    - `jose` access JWTs with a 10-minute TTL.
    - Opaque refresh tokens that rotate, are stored hashed per session, and detect reuse.
  - (B) Self-hosted Keycloak (OIDC with PKCE).
  - (C) A managed identity provider.
- **Recommendation:** A. It adds no infrastructure, revokes sessions immediately, gives full control over phone-based flows, and stays OIDC-compatible if you migrate later.
- **Sub-decisions:**
  - **D-002a** Customer login identifier. Recommendation: phone number plus password. Email is optional for customers and required for merchant and admin users.
  - **D-002b** Phone verification before an SMS provider exists. Options:
    - (i) Allow unverified accounts but block cash orders until verified.
    - (ii) Use the development OTP only in non-production environments.
    - (iii) Have an admin verify accounts manually.

    Recommendation: (i) plus (iii) for the pilot.
  - **D-002c** Session lifetimes. Recommendation:
    - Access token: 10 minutes.
    - Refresh token: 30 days sliding for mobile, 12 hours idle for admin web, 7 days for merchant web.
  - **D-002d** Admin MFA. Recommendation: TOTP for platform admin and finance roles before the pilot.

### D-003 Money representation and rounding
- **Status:** OPEN · **Blocks:** T-PRICING-*, T-ORDER-002 onwards, and settlements.
- **Finding:** TR-A12, TR-B01.
- **Recommendation:**
  - Store amounts as `BIGINT` minor units, with a currency code on every monetary row, following the ISO 4217 exponent (YER = 2).
  - Prices are entered and displayed in whole rials.
  - Line totals are `unit × qty`, with no rounding needed.
  - Percentage fees and commissions use round-half-up to the minor unit. Allocations use the largest-remainder method so the parts always sum to the total.
  - The API sends money as strings of minor units.
- **Alternative:** Use an exponent of 0 for YER, matching how it is actually used. That is simpler, but deviates from ISO and breaks if another currency is added.

### D-004 Launch city and currency regime
- **Status:** OPEN · **Blocks:** seed data, payment provider shortlist, and price configuration.
- **Finding:** TR-B01.
- **Question:** Which city launches first? In Yemen, the rial notes in circulation, the exchange rate and the usable wallets and banks differ between areas administered from Sana'a and from Aden.
- **Recommendation:** Configure currency per city. The code assumes nothing about the city.

### D-005 Revised order state machine
- **Status:** OPEN · **Blocks:** T-ORDER-001.
- **Finding:** TR-A05, TR-A07.
- **Proposal:** the states and transitions in [`order-lifecycle.md`](order-lifecycle.md):
  - Initial state depends on payment method: cash orders start at `PENDING_STORE`, online orders at `PENDING_PAYMENT`.
  - Add `PICKED_UP`, `DELIVERED`, `DELIVERY_FAILED` and `EXPIRED`.
  - Drop the `PAYMENT_FAILED` order state; payment failure lives in the Payment aggregate.
  - Drop `COMPLETED` and treat `DELIVERED` as the terminal success state. Alternatively, keep `COMPLETED` for "delivered and financially closed".

### D-006 Store acceptance timeout
- **Status:** OPEN · **Blocks:** T-ORDER-006.
- **Finding:** TR-A06.
- **Proposal:** Remind the store at 3 minutes and auto-expire at 8 minutes. Both values are configurable per city and per store.

### D-007 Cancellation and refund matrix
- **Status:** OPEN · **Blocks:** T-ORDER-005.
- **Finding:** TR-A08.
- **Proposal:** the matrix in [`order-lifecycle.md`](order-lifecycle.md#cancellation-matrix-proposed). This includes:
  - The cancellation fee amounts. Recommendation: no fees in the MVP.
  - Automatic full refund when the store rejects an order or it expires.

### D-008 Dispatch policy
- **Status:** OPEN · **Blocks:** T-DELIVERY-003 and T-DELIVERY-004.
- **Finding:** TR-A09.
- **Sub-decisions:**
  - **D-008a** When dispatch starts. Recommendation: at `ACCEPTED`, delayed by the store's prep estimate minus the courier ETA buffer.
  - **D-008b** Offer strategy. Recommendation: sequential offers with a 45-second TTL, escalating to the admin queue after 5 offers or 10 minutes.
  - **D-008c** Couriers carry one active delivery at a time in the MVP. Recommendation: yes.
  - **D-008d** Candidate radius. Recommendation: 5 km from the store, configurable per city.

### D-009 Delivery failure after pickup
- **Status:** OPEN · **Blocks:** T-DELIVERY-007.
- **Finding:** TR-A10.
- **Proposal:**
  - The courier logs at least 2 contact attempts and waits 10 minutes before marking the delivery failed.
  - The goods go back to the store, or are disposed of according to store policy.
  - The courier is still paid, and the platform bears the cost.
  - The customer's no-show counter goes up.

### D-010 Inventory policy
- **Status:** OPEN · **Blocks:** T-INVENTORY-002 and T-ORDER-003.
- **Finding:** TR-A13.
- **Proposal:**
  - Each store chooses an inventory mode: `TRACKED` or `AVAILABILITY_ONLY`. The recommended default for restaurants is `AVAILABILITY_ONLY`.
  - Stock is reserved when the order is created.
  - A reservation becomes a sale at `PICKED_UP`.
  - The reservation is released on reject, expiry, or cancellation before `PREPARING`.
  - After `PREPARING`, the merchant chooses whether the stock goes back or is written off.

### D-011 Commission, delivery fee and discount funding
- **Status:** OPEN · **Blocks:** T-PRICING-003, T-ORDER-002 (snapshot fields) and all T-SETTLEMENT-* tasks.
- **Finding:** TR-A14.
- **Questions:**
  1. What is commission calculated on: the item subtotal after merchant-funded discounts?
  2. Is the rate a percentage per merchant, a fixed fee per order, or both?
  3. Who receives the delivery fee for platform couriers and for store couriers?
  4. How are couriers paid: a fixed amount per delivery, a distance band, or a salary?
  5. Does the MVP have a service fee or a small-order fee?
  6. What is the delivery fee model: a flat fee per zone, distance bands, or free above a threshold?
  7. Are taxes due under current Yemeni law? This needs an accountant.
- **Recommendation for the MVP:**
  - A percentage commission per merchant on the item subtotal after merchant-funded discounts.
  - Distance-band delivery fees per city.
  - The delivery fee goes to the platform for platform couriers and to the merchant for store couriers.
  - A fixed payout per delivery for platform couriers.
  - No service fee.
  - All values stored as versioned configuration.

### D-012 Cash custody model
- **Status:** OPEN · **Blocks:** T-SETTLEMENT-003 and T-DELIVERY-006 (the cash-collected step).
- **Finding:** TR-A15.
- **Options:**
  - (A) The courier remits cash to the platform, and the platform settles merchants.
  - (B) The courier pays the merchant at pickup and keeps the customer's cash.
  - (C) Hybrid per store.
- **Recommendation:** A, with a cash-in-hand cap per courier.

### D-013 Double-entry ledger
- **Status:** OPEN · **Blocks:** T-SETTLEMENT-001.
- **Finding:** TR-A16.
- **Recommendation:** A minimal double-entry ledger with immutable entries, enforced at the database level. Have an accountant review the chart of accounts before the pilot.

### D-014 Store-courier model
- **Status:** OPEN · **Blocks:** T-DELIVERY-001 and T-DELIVERY-003.
- **Finding:** TR-A17.
- **Recommendation:**
  - Each courier is either `PLATFORM` or `STORE`, and a store courier belongs to exactly one merchant.
  - Each store chooses a delivery mode: `PLATFORM_ONLY`, `STORE_ONLY` or `STORE_FIRST_THEN_PLATFORM`.

### D-015 Grocery partial availability and units
- **Status:** OPEN · **Blocks:** T-ORDER-008.
- **Finding:** TR-A18, TR-A19.
- **Recommendation:**
  - Before accepting, the merchant may remove unavailable lines, and the total is recomputed.
  - The customer chooses at checkout between "remove missing items" and "cancel the whole order".
  - No substitutions in the MVP.
  - No weighed items in the MVP.

## Priority 2: needed before the pilot

| ID | Decision | Finding | Recommendation | Blocks |
|---|---|---|---|---|
| D-016 | What happens when the quote changes at checkout | TR-A22 | Reject with `409 QUOTE_CHANGED` and return a fresh quote | T-ORDER-002 |
| D-017 | Platform role set and four-eyes approval | TR-A23 | Roles: SUPER_ADMIN, OPS_ADMIN, FINANCE, SUPPORT. Four-eyes approval for settlement payouts only. | T-AUTH-004 |
| D-018 | Online payment provider | TR-B02 | Launch with cash only and research wallets (T-INT-001). (b) A manual wallet-transfer flow is **not** recommended unless reconciliation staff exist. | Phase 8 |
| D-019 | SMS provider | TR-B03 | Pilot 2 aggregators and measure delivery per operator | OTP in production |
| D-020 | Maps provider and fee distance | TR-B04 | Straight-line distance via PostGIS for the MVP; choose the routing provider after a city test | T-INT-004 |
| D-021 | Rules against cash-order abuse | TR-B07 | Verified phone, a limit of 2 active orders, and cash disabled after 3 no-shows | T-ORDER-002 |
| D-022 | Merchant and courier onboarding | TR-B08 | Admins create merchants; couriers apply and admins approve | T-MERCHANT-001, T-DELIVERY-001 |
| D-023 | Data retention policy | TR-B10 | The periods in TR-B10 | T-OPS-006 |
| D-024 | Backup RPO/RTO and hosting budget | TR-B11 | RPO 15 minutes, RTO 4 hours | T-OPS-004 |
| D-025 | Delivery PIN for online-paid orders | TR-C05 | Defer until online payment exists | — |
| D-026 | Hosting environment for staging and production (provider, region, managed PostgreSQL or a VM) | §22 | Decide once the budget is known; sanctions and data-residency constraints apply to Yemen-linked accounts | T-OPS-003 |

## Decisions made without approval (small and reversible)

Each is recorded in an ADR. Any of them can be overruled.

| ID | Decision | Where |
|---|---|---|
| ADR-0001 | Record architecture decisions as ADRs | [adr/0001](adr/0001-record-architecture-decisions.md) |
| ADR-0002 | Version pins: Node 24.13, TypeScript 6.0.3, NestJS 12 ESM, Prisma 7.10.1, pnpm 12 | [adr/0002](adr/0002-toolchain-versions.md) |
| ADR-0003 | No Turborepo initially; plain pnpm workspace scripts | [adr/0003](adr/0003-monorepo-tooling.md) |
| ADR-0004 | API conventions: success and error envelope, request IDs, URI versioning, money as strings | [adr/0004](adr/0004-api-conventions.md) |
| ADR-0005 | Outbox relay design: `SKIP LOCKED`, BullMQ `jobId` deduplication, database-backed timers | [adr/0005](adr/0005-outbox-and-jobs.md) |
