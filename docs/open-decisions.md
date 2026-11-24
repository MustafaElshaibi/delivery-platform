# Decision Register

This register tracks decisions that need the product owner's approval. A decision becomes an implementable business rule only when its status is **APPROVED**.

**No global decision gate.** Each decision lists exactly which tasks it blocks. Work not listed there continues. Where a value is commercial (fees, timeouts, limits), the code reads it from configuration, and the decision only fixes the default value and the policy around it.

- **Statuses:** `OPEN`, `APPROVED`, `APPROVED-WITH-CONDITIONS`, `REJECTED`, `SUPERSEDED`.
- **Findings:** `TR-xxx` items are in [`technical-review.md`](technical-review.md).
- **Phase gates** below mean the latest phase whose tasks must wait for the decision.

## Approval log

| Date | Decision | Approved by | Notes |
|---|---|---|---|
| 2026-11-24 | D-001, D-002 (Option A), D-003, D-013, D-014, D-016, D-017, D-018 | Product owner (session 2 brief) | Conditions recorded per decision below |

---

## Approved decisions

### D-001 Outbox and worker foundation in Phase 1: **APPROVED**

Keep the transactional outbox, BullMQ and worker in Phase 1. The design is in [ADR-0005](adr/0005-outbox-and-jobs.md), and its delivery guarantees were revised in session 2 (at-least-once delivery).

### D-002 Identity: in-app NestJS authentication (Option A): **APPROVED-WITH-CONDITIONS**

Implemented per [ADR-0006](adr/0006-identity-and-sessions.md) and the security policy in [`identity-and-access.md`](identity-and-access.md).

Conditions:

- **Libraries:** use established libraries only (argon2, jose, otpauth, libphonenumber-js). No custom OAuth2/OIDC server, and no Keycloak or managed IdP for now. Keep a migration path to an external IdP.
- **Credentials:** Argon2id password hashing.
- **Access tokens:** `jose` JWTs that live 10 minutes.
- **Refresh tokens:**
  - opaque and stored only as hashes;
  - rotated atomically, with reuse detection;
  - reuse revokes the whole session family;
  - absolute and idle expiry.
- **Signing keys:** managed with a key ID (`kid`) and a documented rotation procedure.
- **Identifiers:** phone and email are normalized and unique.
  - Customers and couriers log in with phone and password.
  - Merchant and admin staff log in with email and password.
- **Verification:**
  - Phone and email verification go through provider interfaces, with an isolated development provider.
  - **Dev OTPs must never work in production.**
  - An admin's manual approval is **not** proof of phone ownership unless a documented procedure exists (D-002b).
- **Account lifecycle:**
  - password reset and change;
  - phone and email change;
  - suspension and activation, which invalidates sessions.
- **Authorization:**
  - RBAC with granular permissions;
  - merchant and branch ownership checks.
- **Admin accounts:**
  - TOTP MFA with recovery codes before the pilot;
  - first admin provisioned without hard-coded credentials.
- **Protection:**
  - rate limiting and brute-force/OTP abuse protection;
  - security audit events.
- **Clients:**
  - secure mobile token storage;
  - BFF cookie sessions with CSRF protection;
  - Socket.IO authentication.

Session lifetimes are configurable.

Open sub-decisions:

| ID | Question | Recommendation | Blocks |
|---|---|---|---|
| D-002b | Can an admin verify a phone manually, and how? | **Not allowed.** Phone ownership is proven only by an OTP delivered to that phone. Until an SMS provider exists (D-019), accounts are created unverified, and cash ordering requires verification (ties to D-021). | Pilot launch (not development) |
| D-002c | Default session lifetimes | Defaults below. All values are configurable via env. | – (defaults implemented, changeable) |

Default lifetimes for D-002c:

| Client | Absolute lifetime | Idle timeout |
|---|---|---|
| Mobile | 90 days | 30 days |
| Merchant web | 30 days | 7 days |
| Admin web | 12 h | 30 min |

### D-003 Money representation: **APPROVED-WITH-CONDITIONS**

- **Representation:** `BIGINT` minor units, explicit currency metadata (with the exponent) and a currency code on every amount.
- **API format:** the amount is serialised as a string.
- **Exchange rates:** never hard-coded. Never assume that all YER markets settle the same way.
- **Condition:** rounding, allocation, negative adjustments, overflow protection and whole-rial cash rules must be defined **before pricing is implemented** (Phase 4). The proposal is in [`pricing-and-inventory.md`](pricing-and-inventory.md#money-rules-proposed-for-confirmation). Rule set **D-003a** awaits confirmation and blocks T-PRICING-001.

### D-013 Double-entry ledger: **APPROVED-WITH-CONDITIONS**

- **Ledger properties:** minimal double-entry, immutable records, balanced transactions, idempotent posting, and reversal transactions.
- **Condition:** the final chart of accounts and the commercial posting policies need review before commercial launch. The proposal is in [`payments-and-settlements.md`](payments-and-settlements.md).

### D-014 Courier ownership: **APPROVED**

- **Courier types:** couriers are platform couriers or merchant couriers.
- **Store delivery modes:** `PLATFORM_ONLY`, `STORE_ONLY` and `STORE_FIRST_THEN_PLATFORM`.
- **Server-side enforcement:** eligibility and merchant/branch ownership are checked on the server.

### D-016 Quote changes: **APPROVED**

If the price, stock, fees or other quote conditions change, the API returns a structured `409 QUOTE_CHANGED` with the new quote, and the customer must confirm again. The customer is never silently charged a different amount.

### D-017 Roles and permissions: **APPROVED**

- **Role model:** platform roles (SUPER_ADMIN, OPS_ADMIN, FINANCE, SUPPORT) and merchant roles (OWNER, MANAGER, STAFF) as proposed.
- **Permissions:** granular, with merchant/branch scoping and least privilege. Ownership is checked on the server. Authorization never relies on role names alone.
- **Admin accounts:** safe provisioning, with privilege-escalation prevention.
- **Open sub-decision D-017b (four-eyes approval for settlement payouts):** recommended yes. It blocks T-SETTLEMENT-004 only.
- **Open sub-decision D-017c (who manages cities and service areas):** the approved matrix does not list it, so `geo.manage` is SUPER_ADMIN-only for now. Recommended: also grant it to OPS_ADMIN, since coverage is day-to-day operations. Blocks nothing.

### D-018 Payment methods: **APPROVED**

- **Launch:** cash first, with a proper electronic-payment architecture behind provider interfaces and isolated sandbox adapters.
- **Provider choice:** no real provider is selected or purchased without approval. That remains **D-018a, OPEN**, and blocks the production online payment flow only.

---

## Open decisions, ordered by the phase they gate

### Gate: before Phase 4 (cart, pricing, orders)

| ID | Decision | Finding | Recommendation | Blocks |
|---|---|---|---|---|
| D-003a | Money rules: rounding, allocation, negatives, overflow, whole-rial cash | TR-A12 | See [`pricing-and-inventory.md`](pricing-and-inventory.md#money-rules-proposed-for-confirmation) | T-PRICING-001 |
| D-004 | Launch city and currency regime (Sana'a vs Aden notes and rates) | TR-B01 | Currency configured per city, as data | Seed data and pricing configuration, T-GEO-001 seed only |
| D-005 | Order, delivery and payment state machines (revised in session 2) | TR-A05, A07 | See [`order-lifecycle.md`](order-lifecycle.md) | T-ORDER-001 |
| D-006 | Store acceptance timeout | TR-A06 | Remind at 3 min, expire at 8 min; configurable | T-ORDER-006 (configuration values only) |
| D-007 | Cancellation and refund matrix | TR-A08 | See [`order-lifecycle.md`](order-lifecycle.md#cancellation-matrix-proposed) | T-ORDER-005 |
| D-010 | Inventory modes and reservation timing | TR-A13 | Stores choose TRACKED or AVAILABILITY_ONLY. Reserve at order creation and commit at pickup. | T-INVENTORY-002, T-ORDER-002 |
| D-011 | Commission base, fee ownership, discount funding, courier pay (data model only now; values later) | TR-A14 | See D-011 notes in [`payments-and-settlements.md`](payments-and-settlements.md) | T-PRICING-003, T-ORDER-002 (snapshot fields) |
| D-012 | Cash custody model per delivery mode | TR-A15 | See [`payments-and-settlements.md`](payments-and-settlements.md#cash-custody-models-proposed) | T-PAY-CASH-003 custody postings (Phase 6) |
| D-015 | Grocery partial availability; no weighed items | TR-A18, A19 | Remove-or-cancel choice; no substitutions or weighed items in the MVP | T-ORDER-008 |
| D-021 | Rules against cash-order abuse | TR-B07 | Phone verified before the first cash order; limit on active orders; no-show threshold. All configurable. | T-ORDER-002 (enforcement hook; values configurable) |

### Gate: before Phase 6 (dispatch and delivery)

| ID | Decision | Recommendation | Blocks |
|---|---|---|---|
| D-008 | Dispatch: start time, sequential offers, TTL, escalation, one active delivery per courier, radius | See [`delivery-lifecycle.md`](delivery-lifecycle.md) | T-DELIVERY-003, T-DELIVERY-004 |
| D-009 | Failed delivery after pickup | Contact attempts and wait timer; goods returned or disposed of; courier still paid | T-DELIVERY-007 |
| D-022 | Merchant and courier onboarding | Admins create merchants; couriers apply and admins approve | T-MERCHANT-001, T-DELIVERY-001 |
| D-023 | Data retention (location, PII, audit) | See [`security.md`](security.md#privacy-and-retention) | T-DELIVERY-002 (location retention), T-OPS-006 |
| D-020 | Maps provider and distance for fees | Straight-line PostGIS distance in the MVP | T-INT-003, T-PRICING-003 (distance-band fee mode only) |

### Gate: before the pilot

| ID | Decision | Recommendation | Blocks |
|---|---|---|---|
| D-002b | Phone verification without SMS | OTP only; no manual admin verification | Pilot |
| D-018a | Real online payment provider | Research wallets (T-INT-001) | Production online payments |
| D-019 | SMS provider | Pilot 2 aggregators per operator | Production OTP |
| D-024 | Backup RPO/RTO and budget | RPO 15 min, RTO 4 h | T-OPS-004 |
| D-025 | Delivery PIN for online-paid orders | Defer | – |
| D-026 | Hosting provider and region | Decide with budget; check sanctions | T-OPS-003 |
| D-017b | Four-eyes approval for settlement payouts | Yes | T-SETTLEMENT-004 |
| D-017c | Grant `geo.manage` (cities, service areas) to OPS_ADMIN | Yes | Nothing (SUPER_ADMIN can manage meanwhile) |

---

## Engineering decisions taken without approval (reversible; recorded as ADRs)

| ID | Decision |
|---|---|
| [ADR-0001](adr/0001-record-architecture-decisions.md) | Record decisions as ADRs |
| [ADR-0002](adr/0002-toolchain-versions.md) | Version pins |
| [ADR-0003](adr/0003-monorepo-tooling.md) | No Turborepo yet |
| [ADR-0004](adr/0004-api-conventions.md) | API conventions |
| [ADR-0005](adr/0005-outbox-and-jobs.md) | Outbox and jobs, **at-least-once** (revised in session 2) |
| [ADR-0006](adr/0006-identity-and-sessions.md) | Identity, sessions, keys and authorization checks (implements D-002 and D-017) |
| [ADR-0007](adr/0007-database-roles.md) | Separate migration and runtime database roles; audit log protection |
