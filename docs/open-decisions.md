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
| 2026-11-25 | D-017c (OPS_ADMIN gets `geo.manage`) | Product owner (session 8, "Yes, grant it") | Operations manages cities and service areas; Finance and Support do not |
| 2026-11-25 | D-003a, D-004 (architecture), D-005 (with corrections), D-006, D-007, D-008, D-009, D-010, D-011 (model), D-012 (accounting conditions), D-015, D-020 (modified), D-021, D-022, D-023 (initial policy), D-025 (modified), D-002b, D-002c (updated defaults), D-017b, D-024 (targets); D-018a, D-019, D-026 provider selection deferred | Product owner (session 10 brief) | Conditions in "Decisions approved 2026-11-25 (session 10)". Launch city, commercial values, accounting/legal review and providers remain open |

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
| D-002b | Can an admin verify a phone manually, and how? | **APPROVED (session 10):** not allowed; see the session 10 table below. | – |
| D-002c | Default session lifetimes | **APPROVED (session 10)** with the updated defaults below. All values are configurable via env. | – |

Default lifetimes for D-002c:

| Client | Absolute lifetime | Idle timeout |
|---|---|---|
| Customer mobile | 90 days | 30 days |
| Courier mobile | 30 days | 7 days |
| Merchant web | 7 days | 12 h |
| Admin web | 12 h | 30 min |

### D-003 Money representation: **APPROVED-WITH-CONDITIONS**

- **Representation:** `BIGINT` minor units, explicit currency metadata (with the exponent) and a currency code on every amount.
- **API format:** the amount is serialised as a string.
- **Exchange rates:** never hard-coded. Never assume that all YER markets settle the same way.
- **Condition:** rounding, allocation, negative adjustments, overflow protection and whole-rial cash rules must be defined **before pricing is implemented** (Phase 4). The proposal is in [`pricing-and-inventory.md`](pricing-and-inventory.md#money-rules-proposed-for-confirmation). Rule set **D-003a was approved in session 10** (see below).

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
- **Sub-decision D-017b (four-eyes approval for settlement payouts): APPROVED in session 10** (see below).
- **Sub-decision D-017c (who manages cities and service areas): APPROVED 2026-11-25.** `geo.manage` is granted to OPS_ADMIN and SUPER_ADMIN.

### D-018 Payment methods: **APPROVED**

- **Launch:** cash first, with a proper electronic-payment architecture behind provider interfaces and isolated sandbox adapters.
- **Provider choice:** no real provider is selected or purchased without approval. D-018a (provider selection) is **deferred**; the provider-independent architecture and sandbox were approved in session 10.

---

## Decisions approved 2026-11-25 (session 10)

The owner approved the following in the session 10 brief. Where these differ from an earlier proposal in the docs, **these win**; the affected docs were corrected in the same session. Commercial values (prices, rates, limits, the production launch city) are **not** approved by any of these: code reads them from configuration, and development fixtures are clearly marked as illustrative and refused in production.

### D-003a Money, rounding and allocation: **APPROVED**

- `BIGINT` minor units in PostgreSQL, TypeScript `bigint` arithmetic, amounts as strings in the API, explicit currency metadata. YER exponent 2.
- **Cash rounding:** configurable increment, initially 100 minor units for YER. Cash orders are rounded **half-up once, on the final payable total**. Online payments use exact amounts (subject to provider capabilities).
- The rounding difference is shown explicitly on the quote, order and receipt. The platform absorbs rounding losses and receives rounding gains through **explicit ledger accounts**.
- **Rates** are integer basis points. Percentage commission is computed **once** on the order-level commission base and rounded half-up to the minor unit.
- **Allocation:** largest-remainder method with deterministic tie-breaking. Components always reconcile exactly.
- Persisted unsigned amounts are non-negative; negative adjustments are an explicit direction, a reversal or the opposite ledger side. Signed balances and intermediates are allowed.
- **Limits:** a single amount is at most 10^15 minor units, with lower configurable business limits. Arithmetic, quantity multiplication, aggregation and serialisation are overflow-checked. No floating point. Different currencies or incompatible markets are never combined.
- Worked examples and invariants: [`pricing-and-inventory.md`](pricing-and-inventory.md#money-rules-d-003a-approved).

### D-004 Geography, markets and currency regime: **APPROVED (configurable architecture)**

- Configurable **markets** (settlement regimes), cities, districts where useful, service areas, currency metadata, time zones, cash rounding, pricing, payment-provider availability and cash/settlement policies.
- Two markets may share the ISO code `YER` but must be settled separately: a lightweight **market identifier** keeps incompatible balances apart. Orders, payment obligations, financial snapshots, ledger accounts, postings and settlements carry the market.
- No foreign-exchange engine. Dev/test fixtures may use example cities (Aden, Sana'a).
- **Still open:** the production launch city. It must not block geography, merchant, catalog, pricing or order work.

### D-005 Domain state machines: **APPROVED WITH CORRECTIONS**

Five independently owned domains: Ordering, Delivery, Payments, Inventory Reservations, Ledger and Settlement. Delivery states are not duplicated in Orders. The approved state sets, the cross-domain transition matrix and the customer-status precedence are in [`order-lifecycle.md`](order-lifecycle.md) and [`delivery-lifecycle.md`](delivery-lifecycle.md).

- **Order:** `AWAITING_PAYMENT, PLACED, ACCEPTED, PREPARING, READY, COMPLETED, REJECTED, EXPIRED, CANCELLED, FULFILLMENT_FAILED`. Cash orders start at `PLACED`; online orders start at `AWAITING_PAYMENT` and become `PLACED` only when the payment policy is met (initially: **confirmed capture before merchant acceptance**, unless an approved provider supports authorise/capture). An order is commercially `COMPLETED` on successful delivery plus the required payment record, not on later settlement or remittance.
- **Delivery:** `PENDING, SEARCHING, ASSIGNED, AT_STORE, PICKED_UP, EN_ROUTE, DELIVERED, FAILED, RETURNED, CANCELLED`, the same names everywhere (schema, domain, API, SQL, tests, docs). `FAILED` never implies that goods were returned or disposed of. Assignment and reassignment history is kept.
- **Payments:** cash `EXPECTED, COLLECTED, VOIDED, NOT_COLLECTED` with expected and collected amounts recorded separately; a partial or disputed collection is explicit and never counts as fully paid. Online payments distinguish pending, customer action required, authorised, captured, failed, expired, voided and unknown (reconciliation). Refunds are separate records: requested, processing, succeeded, failed, unknown; **never succeeded before provider or cash-disbursement confirmation**. Late or out-of-order provider events never reopen a cancelled order.
- **Inventory reservations:** `ACTIVE, COMMITTED, RELEASED, EXPIRED, WRITTEN_OFF`, with partial changes for grocery partial fulfilment.
- **Settlement:** draft, pending approval, approved, payout processing, paid, payout failed (retryable), payout unknown (reconciliation), voided draft. Partial payouts are explicit payout records with an outstanding balance. Posted transactions are never edited.
- Every cross-domain transition defines actor, source state, concurrency condition, invariants, inventory/payment/delivery/ledger effects, history, transaction boundary, outbox events and recovery. Customer-facing status is computed by the backend with a deterministic precedence.

### D-006 Merchant acceptance timeout: **APPROVED**

- Defaults (configurable): quote expiry **5 min**, merchant reminder **3 min**, automatic expiry **8 min**, database recovery sweep about every **30 s**.
- The acceptance deadline starts when the order becomes `PLACED` (not while payment is pending) and is **snapshotted on the order**.
- PostgreSQL deadlines are the source of truth; BullMQ delayed jobs only make execution timely. Acceptance after the deadline is rejected even if the expiry job has not run. Acceptance, cancellation and expiry cannot both succeed.
- On expiry: release reservations, void the cash obligation, void or refund an online payment, record history and reason, notify customer and merchant.

### D-007 Cancellation and refunds: **APPROVED WITH CONDITIONS**

- Customers cancel `AWAITING_PAYMENT` and `PLACED` orders without fees. Merchants reject `PLACED` orders with a reason.
- After acceptance, cancellation goes through support; authorised support agents may cancel `ACCEPTED`/`PREPARING` orders within their permissions. `READY` orders need authorised intervention before pickup. After pickup, the delivery incident workflow applies, not cancellation. Delivered orders cannot be cancelled; complaints, compensation and refunds are separate operations.
- No customer cancellation fees in the MVP.
- Merchant rejection and acceptance timeout: captured online payment → full refund; authorised only → void; cash → void the obligation.
- Every cancellation records actor, reason, previous/new state, time, inventory disposition, payment consequences, courier and merchant compensation, and financial responsibility.
- Prepared, consumed, spoiled or damaged goods are never returned to stock automatically (explicit release or write-off). **Compensation rates are not approved** (configuration, defaults off).

### D-008 Dispatch strategy: **APPROVED WITH CONDITIONS**

- Dispatch starts after merchant acceptance, timed from estimated preparation and courier arrival times. Sequential offers, **one active offer per delivery**, offer TTL **45 s**, radius **3 km → 5 km → configured maximum**, location age ≤ **2 min**, **one active delivery per courier**, escalation after **5 offers or 5 minutes**. Authorised manual assignment. Modes `PLATFORM_ONLY`, `STORE_ONLY`, `STORE_FIRST_THEN_PLATFORM`.
- Ranking: availability and approval, current assignment, merchant/branch eligibility, location freshness, estimated pickup time or distance, cash exposure, idle time/fairness. Ineligible couriers are never auto-assigned; eligibility is re-checked at acceptance, and the offer must belong to that delivery and courier.
- Database-level protection against: two acceptances, two active deliveries per courier, expired offers, assignment after cancellation, stale actions after reassignment, concurrent cash-exposure violations.
- DB deadlines are authoritative (BullMQ delayed jobs plus a sweeper). Before pickup, an unavailable courier can be released and the delivery reassigned. After pickup, reassignment needs authorised intervention and a recorded custody transfer; missed heartbeats alone never transfer goods.

### D-009 Failed delivery after pickup: **APPROVED WITH CONDITIONS**

- Unreachable customer: at least **2 documented contact attempts** and a **10-minute** wait (configurable), with escalation before final resolution.
- Causes are distinguished: customer unreachable, incorrect address, refusal, courier problem, merchant error, damaged or missing goods, platform/system failure, safety incident. No forced waiting during an emergency.
- Explicit incident resolution, return or disposal. Financial responsibility is not assigned to the platform automatically; compensation follows reviewed reason-based policies (not yet approved). Returned or prepared goods never go back to sellable stock automatically. Custody, cash collected, responsible parties, evidence and resolution are recorded. A failure is never recorded as a delivery.

### D-010 Inventory policy: **APPROVED WITH CONDITIONS**

- `AVAILABILITY_ONLY` (default for restaurants; no invented quantities) and `TRACKED` (default for grocery stores with reliable quantities).
- Tracked: `on_hand`, `reserved`, `available`; reserve atomically at order creation, in deterministic order; commit at pickup; release on rejection/expiry/cancellation when usable; explicit write-offs; manual adjustments need a reason and permission; never negative and never reserved > on hand; every change is a movement.
- **Reservation deadlines follow the order and payment lifecycle**: a reservation is never released only because an earlier payment deadline passed after payment succeeded or the store accepted.
- Stock per sellable product or variant. Ingredient-level and warehouse inventory are out of scope.

### D-011 Commissions, fees, discounts and courier earnings: **APPROVED (model and configuration structure)**

- Simple, explicit, **versioned** rules; no generic pricing engine.
- **Commission:** percentage initially, fixed as an explicit strategy. Base = products and options after **merchant-funded** discounts; excludes delivery, service fees and taxes; platform-funded discounts do not reduce it. Never more than the merchant entitlement. Reversed proportionally for approved refunds. Rule and computed values are snapshotted on the order.
- **Delivery fee:** paid by the customer unless an approved promotion covers it. Platform-courier fees belong to the platform; merchant-courier fees belong to the merchant. Zone-based first, distance-based where justified. Fee ownership and actual fulfilment mode are stored. A `STORE_FIRST_THEN_PLATFORM` fallback never raises the confirmed customer total; the internal ownership adjustment is auditable.
- **Discounts** record their funding source; merchant-funded reduce merchant earnings, platform-funded are platform expenses. No negative totals or excessive discounts.
- **Courier earnings** are independent of the delivery fee: configurable base plus optional distance component, snapshotted when the courier accepts; changes only through audited adjustments. Couriers never pre-finance merchants.
- Minimum order per store; service fee disabled initially; taxes configurable only when requirements are confirmed (no invented rates).
- Pilot schedule defaults: merchant settlement weekly, courier earnings weekly, courier cash remittance daily. Deterministic precedence across configuration scopes.
- **No actual percentages, fees, payout rates or cash limits are approved.**

### D-012 Cash custody and accounting: **APPROVED WITH ACCOUNTING CONDITIONS**

- **Platform courier:** customer → platform courier → platform → merchant. Actual collected amount recorded; courier cash-in-hand liability; remittance and reconciliation; platform settles merchant and courier. No courier pre-financing.
- **Merchant courier:** customer → merchant courier → merchant. Platform records commission receivable; merchant-owned delivery fees are not platform revenue; platform-funded discounts create a merchant reimbursement obligation; receivables and payables offset through approved settlement rules.
- **Cash exposure limits** (configurable) count cash held plus expected cash from assigned cash orders, checked atomically at assignment.
- **Discrepancies** are distinguished (customer collection shortage, courier remittance shortage, merchant collection discrepancy, overpayment, change returned, disputed collection, cash loss, approved write-off) and held in suspense until reviewed. Shortages are not automatically courier debt; customers are never charged again automatically; overpayments are returned as change or through an audited refund. No customer wallet.
- Postings balance per currency **and market**, use positive amounts, are immutable, have stable source identifiers and are idempotent through the ledger's own unique key (not only temporary idempotency records). Refund liability is distinct from refund disbursement.
- **Condition (D-013):** the final chart of accounts, classification, compensation policies and settlement procedures need qualified accounting review before real-money production use.

### D-015 Grocery partial fulfilment: **APPROVED WITH CONDITIONS**

- Fixed-unit and fixed-pack products only; no variable weight, no free-form substitutions.
- Customer preference at order time: remove unavailable items and continue / ask me first / cancel if anything is unavailable.
- Backend recomputes totals, discounts, commission and minimum-order eligibility; never raises the confirmed total without explicit approval; keeps the original snapshot and approved revisions; updates payment obligations and reservations atomically; cancels if nothing remains. "Ask me" uses an explicit pending-amendment record with a configurable response deadline. A failed minimum order never proceeds silently. Online refund adjustments use the payment workflow; no duplicate refunds or inconsistent snapshots.

### D-020 Maps and distance pricing: **APPROVED WITH MODIFICATIONS**

- PostGIS polygons for service areas and PostGIS filtering for nearby stores and couriers. Zone/service-area delivery fees first.
- Straight-line distance only for approximate filtering and estimates, never presented as road distance. Road-distance pricing is a future strategy after a provider is verified, behind provider-independent mapping, geocoding and routing interfaces.
- Addresses support a pin, latitude/longitude, landmark description, contact phone, delivery instructions, city and service area.
- **No maps provider is selected or purchased yet**; no self-hosted routing engine without a demonstrated need.

### D-021 Cash-order abuse protection: **APPROVED**

- Verified phone required before real order creation. Active cash orders: **1** for new customers, **2** for established customers (defined by successfully completed orders and account history). Manual review after **2 confirmed customer-caused no-shows within 30 days**. Configurable value and frequency limits and risk-based restrictions.
- Merchant, courier, platform or system failures never count against the customer. No permanent automatic suspension; authorised review with reasons and a way to lift restrictions. Limits are enforced atomically.

### D-022 Merchant and courier onboarding: **APPROVED**

- Customer self-registration; administrator-created merchant organisations; secure one-time invitations for merchant owners, merchant/branch employees and platform staff; courier applications with administrative approval; merchant courier nomination and approval. No plaintext or reusable passwords are sent or stored.
- Merchant organisation and physical branches (stores) are separate; many branches per merchant. Memberships are scoped to the merchant and optionally to specific branches; **no global role ever grants access to another merchant's data**.
- Explicit onboarding, approval, activation, suspension and rejection states. Verification documents go to private object storage (only what is necessary). Admin and merchant web screens use the real API.

### D-023 Privacy and data retention: **APPROVED AS INITIAL TECHNICAL POLICY (legal confirmation pending)**

- Configurable retention: raw courier GPS pings 30 days; latest courier location overwritten and removed when no longer needed; per-delivery summaries kept with the delivery; idempotency responses 72 h; financial source references and posting de-duplication kept with the financial records; processed-event markers at least as long as the maximum replay window; notification payloads 90 days; audit logs 2 years (initial); financial and order records per statutory/contractual periods; deleted-account personal data anonymised when permitted.
- Live tracking only during an active authorised delivery; courier access to customer phone, address and instructions ends when the assignment ends or is transferred; exceptional later access is permission-gated and audited. Legal holds and exceptions supported.
- **No Yemeni statutory periods are invented**; irreversible purges stay disabled in production until the policy is reviewed.

### D-025 Delivery confirmation PIN: **APPROVED WITH MODIFICATIONS**

- Implemented before the pilot. Required for online-paid deliveries and for configurable higher-risk cash deliveries.
- Per-delivery code: expiry, attempt limit, single use, stored securely (hash), bound to the assignment and customer, verified on the server; **never shown to the courier**.
- The PIN confirms handover only; cash collection is a separate verified operation. Audited support-assisted fallback; no unrestricted courier bypass.

### Sub-decisions approved in session 10

| ID | Decision |
|---|---|
| **D-002b** | **APPROVED.** Only redeeming a valid, unexpired, purpose-bound code delivered to the phone verifies it; sending a code does not. Admins cannot mark a phone verified. Identity or onboarding approval is separate from phone verification. Unverified customers may register and browse but not place real orders. Dev OTP providers never run in production. The same principles apply to email. |
| **D-002c** | **APPROVED with updated defaults** (all configurable): access token 10 min; customer mobile 90 d absolute / 30 d idle; **courier mobile 30 d / 7 d**; **merchant web 7 d / 12 h**; admin web 12 h / 30 min. Strict rotation and reuse detection; single-flight refresh in clients; recent authentication and MFA for sensitive privileged and financial operations. The admin BFF's per-process refresh de-duplication must be replaced or covered by a verified deployment strategy before multiple instances run. |
| **D-017b** | **APPROVED.** Two distinct authorised people for settlement payouts (preparer and independent approver; the same person can never do both, through any role). A material change invalidates an approval. Approver identity, time, amount, recipient and references are recorded. The same separation applies to sensitive manual ledger corrections. No production bypass. |
| **D-018a** | **Provider selection deferred.** Approved for development and MVP: cash-first launch, provider-independent online payments, isolated sandbox provider, verified webhook contracts and reconciliation. Real electronic payments stay disabled until approved. Research local providers (merchant API access, signed webhooks, settlement, refunds, currency, fees, account and legal availability). No manual wallet transfers or screenshot verification as a production method. |
| **D-019** | **Evaluation strategy approved; vendor deferred.** Evaluate at least two SMS providers across Yemeni operators (delivery rate, latency, OTP reliability, cost, sender restrictions, failures, API security, delivery reports). SMS, email and push stay behind interfaces. A disabled or unconfigured provider must not cause endless retries. No OTPs or secrets in production logs. |
| **D-024** | **APPROVED as operational targets:** RPO 15 min, RTO 4 h. Automated full backups, PITR (WAL archiving or managed equivalent), encrypted off-site storage, object-storage backup, monitoring and alerts, documented restores, regular exercises, defined Redis/queue recovery, payment and payout reconciliation after restore. Targets are not claimed until a recovery test proves them; restores must not re-execute external operations or duplicate financial transactions. |
| **D-026** | **Provider selection deferred.** Keep the approved architecture: Docker, separate API and worker, PostgreSQL, Redis, S3-compatible storage, reverse proxy and HTTPS, monitoring, secret management, separate staging and production, automated backups. No Kubernetes. No purchase or commitment without approval. The admin-web production runtime must be resolved before claiming production readiness. |

## Still open (owner decisions)

| Item | Blocks |
|---|---|
| Production launch city (D-004) | Production data only; never blocks development |
| Commercial values: commission rates, delivery fees, courier payout rates, cash limits, compensation policies (D-007, D-009, D-011, D-012) | Production activation of pricing and settlement (development uses marked fixtures) |
| Accounting review of the chart of accounts and posting policies (D-012, D-013) | Real-money production use |
| Legal confirmation of retention periods (D-023) | Enabling irreversible purges in production |
| Online payment provider (D-018a) | Production online payments |
| SMS provider (D-019) | Production OTP, hence real customer ordering |
| Maps provider (D-020) | Road-distance pricing (zone fees work without it) |
| Hosting provider (D-026) | Deployment |
| D-008 maximum dispatch radius (`DISPATCH_MAX_RADIUS_METERS`); unset = the search stops at 5 km | Couriers farther than 5 km are never offered |
| D-008 courier arrival estimate (`COURIER_ARRIVAL_ESTIMATE_MINUTES`); unset = searching starts when the store accepts | Couriers may arrive before the food is ready |
| D-012 courier cash exposure limit per market (`COURIER_CASH_EXPOSURE_LIMIT_MINOR`); unset = computed but not enforced | Limiting how much cash one courier holds |
| D-011 courier payout rules (base + optional distance) | Courier earnings and settlements (T-DELIVERY-010) |
| What makes a customer "established" for D-021 (2 active cash orders instead of 1): number of completed orders and any account-history condition. Configured by `CASH_ESTABLISHED_MIN_COMPLETED_ORDERS`; **unset by default, so every customer keeps the 1-order limit** | Raising the cash-order limit for regular customers |
| How an existing account with no merchant membership (a customer, courier or staff email) accepts a merchant invitation (T-AUTH-019, D-022). It cannot sign in to merchant web today. Options: a verified-email acceptance flow, or accepting from another signed-in client | Onboarding people who already have an account; platform support handles it until decided |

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
| [ADR-0008](adr/0008-outbox-delivery-guarantees.md) | Outbox delivery guarantees |
| [ADR-0009](adr/0009-ledger.md) | Minimal double-entry ledger (implements D-013) |
| [ADR-0010](adr/0010-postgis-and-geography.md) | PostGIS placement and spatial data access |
| [ADR-0011](adr/0011-markets-and-merchants.md) | Markets (settlement regimes), merchants, branches and scoped memberships (implements D-004, D-022) |
| Session 13 | New permissions: `couriers.manage` (Operations, SUPER_ADMIN) for courier applications and status; `deliveries.manage` (Operations, Support, SUPER_ADMIN) for escalations and incidents; `courier.work` for the COURIER role. |
| Session 13 | Delivery depends on ordering only through `OrderFulfilmentPort` (ordering implements it), so the modules never import each other in a cycle. Lock order everywhere: order row, then delivery row, then courier row. |
| Session 13 | Permissions follow the account's roles, not the client the session came from (ADR-0006): an approved courier's customer-app session can also call courier routes. Tightening per client is possible later. |
| Session 12 | Store coverage for browse and checkout: a customer point is served by the branches of every active city that has an active service area covering the point (no radius invented; road distance needs D-020). Reversible: one query in `ServiceAreaQueries`. |
| Session 12 | `409 QUOTE_CHANGED` names the fresh quote in the standard error envelope (`details: [{field: "quoteId", issue: <id>}, {field: "reason", issue: "changed"\|"expired"}]`) instead of embedding the quote, so the envelope (ADR-0004) stays unchanged; clients read it with `GET /checkout/quotes/:id`. |
| Session 12 | Merchant reject reason codes (`OUT_OF_STOCK, TOO_BUSY, CLOSING, CANNOT_PREPARE, OTHER`) are UX categories for reporting, not compensation rules. |
| Session 12 | New permission `pricing.manage` for delivery-fee and commission rules, granted to FINANCE and SUPER_ADMIN (least privilege; Operations does not get it). Reversible: change the role mapping in `permissions.ts`. |
