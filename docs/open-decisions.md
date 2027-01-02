# Decision Register

This register tracks decisions that need the product owner's approval. A decision becomes an implementable business rule only when its status is **APPROVED**.

**No global decision gate.** Each decision lists exactly which tasks it blocks. Work not listed there continues. Where a value is commercial (fees, timeouts, limits), the code reads it from configuration, and the decision only fixes the default value and the policy around it.

- **Statuses:** `OPEN`, `APPROVED`, `APPROVED-WITH-CONDITIONS`, `REJECTED`, `SUPERSEDED`.
- **Findings:** `TR-xxx` items are in [`technical-review.md`](technical-review.md).
- **Phase gates** below mean the latest phase whose tasks must wait for the decision.

## Approval log

| Date | Decision | Approved by | Notes |
|---|---|---|---|
| 2026-12-24 | D-074a to D-074n (promo codes in the books, codes at stores with their own courier, wrong or missing items, refused prepared food, one bank, change money, tips, the order cash box, time to complain, fee and second trip, refund routes, when stores are paid, wrong courier pay, goodwill) | Product owner (session 57) | Business choices only. The accountant still confirms accounts and entries; maximum amounts stay open |
| 2026-11-29 | DC-001 scopes and requirements restated; D-011 (commission, delivery fees, courier earnings); D-012 (cash exposure display, remittance schedule); D-007/D-009 (compensation policy model, incident categories); D-012/D-013 (accounting architecture and reports); D-023 (retention administration); D-018a (Stripe Connect evaluation, future providers); D-019 (evaluation order, email provider architecture); D-020 (map provider architecture); **D-026 (VPS topologies A/B/C)**; **MinIO object storage**; D-024 (backup implementation); **Wassel branding**; **D-025 updated defaults (6 digits, 30 min)**; DC-003 (market selection through checkout, branch coverage); D-004/D-017c (country activation permissions); international phones and addresses | Product owner (session 28 brief) | See "Decisions approved 2026-11-29 (session 28)". The production-activation requirements in "Still open" remain |
| 2026-11-24 | D-001, D-002 (Option A), D-003, D-013, D-014, D-016, D-017, D-018 | Product owner (session 2 brief) | Conditions recorded per decision below |
| 2026-11-25 | D-017c (OPS_ADMIN gets `geo.manage`) | Product owner (session 8, "Yes, grant it") | Operations manages cities and service areas; Finance and Support do not |
| 2026-11-26 | DC-001 (dynamic configuration), D-004 (Aden launch, GCC expansion), D-008 (radii 3/5/8 km, 10-min lead time), D-012 (market cash limit + courier override), D-011 (payout strategies, revenue model), D-021 (5 completed orders), D-022/T-AUTH-019 (existing-account invitations, 24 h), D-018a (cash + Stripe test mode), D-019 (Twilio, Vonage, httpSMS, WhatsApp OTP), D-020 (maps architecture), DC-002 (session application scopes), DC-003 (market isolation), DC-004 (change semantics) | Product owner (session 15 brief) | See "Decisions approved 2026-11-26 (session 15)". Commercial amounts, accounting classification, retention periods and hosting stay open |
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

### D-027 Pending amendment timing: **OPEN**

- D-015 approves a configurable customer response deadline, but no duration is approved. What deadline should each market use?
- When the customer does not respond, should the order cancel or should the available items proceed, subject to the minimum order? The proposed `ordering.amendments` policy must have no default; these outcomes require an explicit market choice.
- How should that deadline interact with the D-006 merchant acceptance deadline? In particular, may it extend acceptance, and which expiry takes precedence if both deadlines pass? No extension or precedence rule is approved.

### D-020 Maps and distance pricing: **APPROVED WITH MODIFICATIONS**

- PostGIS polygons for service areas and PostGIS filtering for nearby stores and couriers. Zone/service-area delivery fees first.
- Straight-line distance only for approximate filtering and estimates, never presented as road distance. Road-distance pricing is a future strategy after a provider is verified, behind provider-independent mapping, geocoding and routing interfaces.
- Addresses support a pin, latitude/longitude, landmark description, contact phone, delivery instructions, city and service area.
- **No maps provider is selected or purchased yet**; no self-hosted routing engine without a demonstrated need.

### D-021 Cash-order abuse protection: **APPROVED**

- Verified phone required before real order creation. Active cash orders: **1** for new customers, **2** for established customers (defined by successfully completed orders and account history). Manual review after **2 confirmed customer-caused no-shows within 30 days**. Decided 2026-12-06: new cash orders are **blocked until reviewed**, and **Operations only** lift the block, with a reason. Configurable value and frequency limits and risk-based restrictions.
- Merchant, courier, platform or system failures never count against the customer. No permanent automatic suspension; authorised review with reasons and a way to lift restrictions. Limits are enforced atomically.

### D-022 Merchant and courier onboarding: **APPROVED**

- Customer self-registration; administrator-created merchant organisations; secure one-time invitations for merchant owners, merchant/branch employees and platform staff; courier applications with administrative approval; merchant courier nomination and approval. No plaintext or reusable passwords are sent or stored.
- Merchant organisation and physical branches (stores) are separate; many branches per merchant. Memberships are scoped to the merchant and optionally to specific branches; **no global role ever grants access to another merchant's data**.
- Explicit onboarding, approval, activation, suspension and rejection states. Verification documents go to private object storage (only what is necessary). Admin and merchant web screens use the real API.

### D-023 Privacy and data retention: **APPROVED AS INITIAL TECHNICAL POLICY (legal confirmation pending)**

- Configurable retention: raw courier GPS pings 30 days; latest courier location overwritten and removed when no longer needed; per-delivery summaries kept with the delivery; idempotency responses 72 h; financial source references and posting de-duplication kept with the financial records; processed-event markers at least as long as the maximum replay window; notification payloads 90 days; audit logs 2 years (initial); financial and order records per statutory/contractual periods; deleted-account personal data anonymised when permitted.
- Live tracking only during an active authorised delivery; courier access to customer phone, address and instructions ends when the assignment ends or is transferred; exceptional later access is permission-gated and audited. Legal holds and exceptions supported.
- **No Yemeni statutory periods are invented**; irreversible purges stay disabled in production until the policy is reviewed.

> **Partly implemented in session 44b (T-OPS-006, [retention](retention.md), [ADR-0029](adr/0029-data-retention.md)):** courier location pings only. Permissions `retention.read` (Operations, SUPER_ADMIN) and `retention.manage` (SUPER_ADMIN, with recent authentication to change a period or release a hold).
>
> **Extended 2026-12-22:** notification content, verification message addresses, latest courier positions and part of the audit log. **Open questions for the owner:** (1) only account security events and profile views are purged from the audit log after 2 years; which other audit records, if any, may be? (2) should the audit purge have its own database login?
>
> **Open question for the owner:** is that the intended "restricted approval", or must a second person approve releasing a legal hold or enabling production purges? Today one SUPER_ADMIN can release a hold, and production purging is a deployment setting.

### D-025 Delivery confirmation PIN: **APPROVED WITH MODIFICATIONS**

> **Implemented in session 25 (T-DELIVERY-009, [ADR-0018](adr/0018-delivery-pin.md)); defaults updated in session 28 (T-DELIVERY-013)** to the owner's values: 6 digits, 5 wrong codes, 30-minute validity, a re-issue limit, and deterministic risk rules per market (cash threshold, all cash orders, new customers, prior customer-caused failed deliveries). The session-25 four digits (TR-C05) and 120 minutes are superseded. The code is issued when the customer asks for it, not at assignment, so that only a hash is ever stored.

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
| **D-026** | **Superseded in session 28: VPS topologies A/B/C approved (see below).** Earlier text: **Provider selection deferred.** Keep the approved architecture: Docker, separate API and worker, PostgreSQL, Redis, S3-compatible storage, reverse proxy and HTTPS, monitoring, secret management, separate staging and production, automated backups. No Kubernetes. No purchase or commitment without approval. The admin-web production runtime must be resolved before claiming production readiness. |

## Decisions approved 2026-11-26 (session 15)

These take precedence over earlier proposals where they conflict. Numbers below are **defaults** entered as configuration (editable in the Admin Dashboard within validated bounds), not invariants. Invariants (authorization, database guards, ledger balance, OTP security, one market and currency per order) are never configurable.

### DC-001 Dynamic administration of business policies: **APPROVED**
- Every operational and commercial policy is managed from the Admin Dashboard, stored in PostgreSQL (authoritative; Redis may only cache), effective without a restart.
- Infrastructure settings and secrets stay in the environment or a secret manager. Provider credentials may be entered through authorized admin workflows, stored encrypted or as secret-manager references, and are never returned in plaintext.
- Typed, domain-specific policies with units, defaults, ranges and cross-field validation; per-policy valid scopes (platform, country, market, city, service area/zone, merchant, store, courier); deterministic precedence (most specific wins); revisions with actor, reason, previous and new values; rollback as a new revision; optimistic concurrency.
- Permissions: SUPER_ADMIN platform-wide and sensitive; OPS_ADMIN geography, dispatch and operations; FINANCE pricing, commissions, payouts, cash limits; SUPPORT read-only; merchant OWNER/MANAGER only explicitly permitted merchant or branch settings.
- Architecture: [ADR-0012](adr/0012-policy-configuration.md).

### DC-004 Configuration changes and existing operations: **APPROVED**
A change applies to operations that start after it. Values read when an operation starts are stored on that operation (order deadlines, offer expiry, dispatch time, quote expiry, payouts, prices, commissions) and are never changed retroactively. Disabling a provider stops new attempts but keeps reconciliation and refunds of existing ones. Changing a cash limit can block new assignments but never erases custody obligations. Changing a radius never reassigns a courier.

### D-004 Launch city and expansion: **APPROVED**
- Initial production launch: **Aden, Yemen**, currency **YER**, under its own operating market and settlement regime.
- The architecture must support other Yemeni cities and governorates and GCC countries (Saudi Arabia, UAE, Oman, Qatar, Kuwait, Bahrain) without a rewrite: country → administrative region → city → service area / zone; markets (settlement regimes) stay distinct from geography; currencies with 0, 2 or 3 minor digits from verified metadata; no mixing of currencies in balances; one order in one market and currency; no FX engine.
- Only Aden is configured as the intended production market. Other countries and cities are never active without valid geographical, commercial, financial and operational configuration. Aden is entered through the dashboard (development and staging use seeds), never hardcoded in migrations.

### D-008 Dispatch radius and timing: **APPROVED**
- Default radii **3 km → 5 km → 8 km** (the maximum is a default, not a hard limit); metres internally; positive, increasing, bounded. The courier-to-store radius is separate from the customer delivery distance.
- Preparation-aware dispatch: `dispatchAt = acceptedAt + max(0, preparationEstimate − leadTime)`, default lead time **10 min**; a planning estimate, not a road ETA. If the store marks the order ready earlier, dispatch starts at once. PostgreSQL deadlines are authoritative; jobs and the sweeper follow them; no duplicate searches.

### D-012 Courier cash exposure limit: **APPROVED**
- Market default limit, with an optional courier-specific override set by Finance; effective = courier override, else market default. Both shown in the dashboard.
- Exposure = cash held and not handed over + expected cash of assigned cash deliveries + unresolved cash custody. Enforced atomically at offer acceptance and manual assignment.
- No silent unlimited default: **without a configured limit, cash deliveries are not offered or assigned** (non-cash deliveries are unaffected). Daily remittance and reconciliation are configurable. Amounts are entered in the dashboard; none is hardcoded.

### D-011 Courier earnings and platform revenue: **APPROVED**
- Payout model: base + distance compensation + approved additions. Initial strategy: **fixed payout by delivery zone**. Supported strategies: fixed per delivery, fixed by zone, base + distance, waiting-time, failed-delivery compensation, bonuses, audited adjustments; market, zone and justified courier-specific rules (Finance).
- The courier sees the payout before accepting; the accepted payout and rule version are snapshotted and never reduced retroactively. Payouts are independent of the customer delivery fee. Merchant couriers are paid by their merchant unless separately agreed; platform couriers never pre-finance merchants.
- Revenue: merchant commission + delivery-fee margin with platform couriers. Percentage commission is primary, fixed allowed. Commission base = eligible product and option totals after merchant-funded discounts; platform-funded discounts do not reduce the merchant's entitlement or the base. Delivery fees belong to the platform for platform couriers and to the merchant for merchant couriers. Market, merchant and store commission overrides; versioned, zone-based delivery fees (road-distance later); merchant- and platform-funded promotions; minimum order values; service fees (disabled initially); taxes where legally required. STORE_FIRST_THEN_PLATFORM fallback never raises a confirmed total without approval and records the actual mode and financial responsibility.

### D-021 Established customer: **APPROVED**
- Default threshold **5 successfully completed orders** (configurable). Limits stay **1 active cash order** (new) and **2** (established), configurable.
- **Changed 2026-12-25 (D-112, not built yet):** orders for a later time get their own allowance of 1 (2 if established) and do not count here.
- Optional conditions: verified phone (always mandatory for real ordering), minimum account age, completed orders, no fraud restriction, no unresolved financial obligation, recent confirmed customer-caused no-shows. Only COMPLETED orders count. Limits are enforced atomically. No permanent suspension from an automated counter; review with audit history.

### D-022 / T-AUTH-019 Existing-account merchant invitations: **APPROVED**
One identity with several roles and memberships. A standalone acceptance page that needs no existing membership; acceptance requires authentication and verified ownership of the invited email. Tokens: secure random, hashed, expiring (default **24 h**, configurable), single use, revocable, bound to recipient, merchant, branch scope and role, audited. Never merge accounts on an unverified email; never grant membership because a link was opened; re-check inviter permission, merchant status, role and scope at acceptance; membership and consumption in one transaction.

### D-022 / T-MERCHANT-005 Merchant verification documents: **APPROVED** (session 33)
- **Types:** commercial registration, owner ID, tax certificate, other.
- **Upload:** the merchant's OWNERs and Operations (`merchants.manage`).
- **View:** only the merchant's OWNERs and staff with `merchants.manage`; staff views are audited.
- **Review:** each document is accepted or rejected, with a reason. No document is required yet to activate a merchant.
- **Retention:** everything is kept, including replaced documents; no purge until the legal review (D-023).

### D-018a Payment methods and providers: **APPROVED WITH CONDITIONS**
- Initial methods: **cash on delivery** and **Stripe** (first electronic adapter, **test mode** first). Production needs verified account eligibility, supported markets and currencies, legal requirements and the settlement model (Stripe Connect or another arrangement to be reviewed); a Yemen-registered company may not be able to activate Stripe directly, and restrictions are never bypassed.
- Provider registry with explicit capabilities (initiate, authorize, capture, status, webhook verification, void, full/partial refund, reconciliation, settlement info); methods distinct from providers; per country, market and currency; sandbox or production; admin management of implemented adapters (no uploaded code). Official Stripe SDK, hosted collection, no card data stored, verified webhooks, amount/currency/market/order checks, idempotency, no automatic switch after an uncertain outcome, no screenshot proof.
- Future Yemeni banks and wallets (Al-Qutaibi, Al-Kuraimi, Aden Bank, Cash Pay, YemenPay, others) only after their official merchant integration documentation is verified; no fabricated APIs.

### D-035 Extra online payment obligation edges: **APPROVED** (2026-12-11)
The online obligation mirrors its provider attempt, with the edges in [payment-lifecycle.md §2.1](payment-lifecycle.md#21-online-obligation-payments-where-method--online) beyond the D-005 diagram (`REQUIRES_ACTION → CAPTURED/UNKNOWN/EXPIRED/VOIDED`, `UNKNOWN → REQUIRES_ACTION/PENDING/EXPIRED/VOIDED`, `PENDING → VOIDED`). Unblocks payment slice S1 (T-PAYMENT-001).

### D-019 SMS, WhatsApp and OTP providers: **APPROVED**
Twilio, Vonage, httpSMS (Android gateway; device, SIM and throughput limits accounted for) and WhatsApp Business authentication templates (official API only). Channels are distinct from providers; ordered primary/fallback chains per country, market, channel and operator; admin management with encrypted credentials, testing, health and statistics. One authoritative challenge per verification (expiry, attempt limits, replay protection, atomic consumption, purpose binding); delivery attempts are separate from verification attempts; a timeout is not a failure; no conflicting codes on fallback; no OTPs in logs or responses; development providers never in production. Real delivery tests on Yemeni networks before production activation.

### D-020 Maps, geography and routing: **APPROVED**
PostGIS for spatial data and queries; OSM-based data; Flutter Map or MapLibre on mobile; a production tile provider (no unrestricted public OSM tiles or Nominatim); provider-independent geocoding, reverse geocoding, routing and travel-time estimation (Google, Mapbox, MapTiler, OSRM or others later); licensing and attribution respected; straight-line distance never presented as road distance; zone-based fees first.

### DC-002 Application-specific session scopes: **APPROVED** (supersedes the session-13 engineering choice)
One identity; every session carries a server-enforced application context (CUSTOMER_APP, COURIER_APP, MERCHANT_WEB, ADMIN_WEB) bound at sign-in. Authorization combines account status, session scope, assurance (MFA, recent authentication), roles, permissions, memberships and ownership. A customer-app session never gets courier privileges because the account is a courier; refresh never widens a session; the same rules apply to REST, BFF sessions and future Socket.IO. No separate identity stores, no custom OAuth server.

### DC-003 Geographic overlap and market isolation: **APPROVED** (supersedes the session-12 coverage choice)
The country, market, city and service area of a delivery address are resolved deterministically. Cities sharing a currency are not assumed to share a settlement market. A store is shown only if it can really serve the address under its market rules (status, market compatibility, zones, branch coverage, delivery mode). Ambiguity across incompatible markets requires explicit resolution. The same eligibility applies at browse, cart, quote, checkout, order, dispatch, assignment, payment and settlement; confirmed orders keep their market, currency and address snapshots.

## Decisions approved 2026-11-29 (session 28)

The owner's session-28 brief. It takes precedence over earlier proposals where they conflict; everything approved earlier stays valid unless changed here. Only what is new or changed is recorded; the brief's wording is not repeated. Commercial values remain configuration, never code.

| Decision | What is approved or changed | Tasks |
|---|---|---|
| **DC-001 / DC-004** (restated) | Every operational, financial, commercial, geographical, integration and **branding** policy is managed from the Admin Dashboard on the existing ADR-0012 system (no second configuration system). Scopes as needed per policy: platform, country, market, region, city, service area, delivery zone, merchant, store, courier, with deterministic precedence. Typed values, ranges, units, defaults, effective and inherited values, versions, effective dates where needed, audit, reasons, optimistic concurrency, rollback by new revision. Security guarantees, database constraints, accounting invariants and authorization are never switchable. | T-CONFIG-005 (more scopes, effective-value inspection), T-CONFIG-003 |
| **D-011 commission** | Model: merchant commission + delivery-fee margin with platform couriers. Market default percentage; by business category; merchant and branch overrides; fixed per order; temporary promotional rules; effective dates. Base: eligible products and options after merchant-funded discounts; platform-funded discounts never reduce it; delivery fees, service fees and taxes excluded. Restaurants 10% and groceries 5% are **evaluation examples only**. No subscriptions, advertising or tiers in the MVP. | T-PRICING-004 |
| **D-011 delivery fees** | Zone-based first. Pricing by market, city, **origin zone and destination zone**, merchant or branch override, delivery mode. Strategies: fixed, zone, origin-to-destination zone, distance, base + distance (distance only with verified routing; straight line is never shown as road distance). Minimum order amounts configurable. Platform-courier and merchant-courier revenue stay distinct. | T-PRICING-005 |
| **D-011 courier earnings** | Base + distance + approved additions: fixed, zone, base + distance, waiting time, failed delivery, return trip, bonuses, audited adjustments, courier-specific arrangements. Explicit strategies only. Shown before acceptance, snapshotted, never reduced retroactively. Merchant couriers are paid by their merchant. Couriers never pre-finance merchants. | T-DELIVERY-012 |
| **D-012 cash exposure** | Unchanged model (market default + courier override). The Finance view shows the default, override, effective limit, cash held, expected cash, unresolved custody and remaining exposure, without double counting. Over-limit couriers stay eligible for non-cash deliveries. Remittance schedule configurable, daily by default. | T-WEB-015 |
| **D-007 / D-009 compensation** | Compensation depends on failure reason, order and delivery stage, actual preparation and courier activity, custody, responsibility and authorized review; never one rule for all. Incident categories listed in the brief. Principles: no customer fee before acceptance; no compensation for unprepared goods on rejection; preparation and courier movement evaluated; platform-caused failures are borne by the platform; merchant-caused by the merchant agreement; courier-caused only after investigation; safety incidents never require unsafe waiting. Strategies: fixed, percentage, stage, reason, verified distance, caps, manual authorized adjustments. **Nothing is deducted automatically because an incident was recorded**; evidence, review, authorization and immutable ledger adjustments. Amounts and legal responsibility await commercial and accounting review. | T-DELIVERY-014, T-CONFIG-003 |
| **D-012 / D-013 accounting** | Keep the double-entry ledger as the platform's operational ledger, with exports and future ERP integration. Complete the chart of accounts (the brief's list). Reports: trial balance, general ledger, account, merchant and courier statements, settlement, cash custody, reconciliation, refunds, adjustments; CSV first. Strict market and currency segregation. An accounting review package (accounts, posting rules, scenarios, worked examples, principal-or-agent review). Real-money operation still needs qualified review. | T-SETTLEMENT-006, T-SETTLEMENT-004/005 |
| **D-023 retention** | Configurable per country, market where relevant, and data category; the earlier initial defaults stand. Admin **Data Retention** section: effective and country policies, history, dry-run reports, job status, legal holds, restricted approval. No invented statutory periods; no irreversible production deletion of legally relevant data until verified. | T-OPS-006 |
| **D-018a payments** | Cash first; Stripe the first electronic adapter (test mode). **Stripe Connect** is the preferred candidate for marketplace collection and settlement, to be verified (eligibility, countries, markets, currencies, onboarding, refunds, fees, legal). Future Yemeni banks, wallets and GCC gateways only after their official APIs are verified. Providers managed in the dashboard; production electronic methods stay disabled until approved. | T-PAYMENT-006, T-PAYMENT-007 |
| **D-019 messaging** | Evaluation order Twilio → Vonage → httpSMS ([NdoleStudio/httpsms](https://github.com/NdoleStudio/httpsms)) → WhatsApp OTP; the actual primary and fallbacks are dashboard configuration (by country, market, operator where reliable, channel, capability, availability). **Transactional email provider architecture** (invitations, staff invitations, email verification, password recovery, account notices) with no mandatory provider. No paid messages in automated tests. | T-NOTIFY-007, T-NOTIFY-004, T-AUTH-016 |
| **D-020 maps** | Flutter Map first (MapLibre where justified), OSM data, a production tile provider, PostGIS, provider-independent geocoding, reverse geocoding, routing and travel time; **different providers per capability allowed**; dashboard selection and activation. Road-distance pricing only after routing quality is verified in the market. No purchases without authorization. | T-GEO-010 |
| **D-026 deployment** | **Approved with modifications:** simple VPS deployment with Docker Compose. **Topology A** (preferred first): everything on one VPS. **Topology B:** applications on VPS 1, PostgreSQL/PostGIS, MinIO (and Redis where appropriate) on VPS 2. **Topology C:** separate servers later. Moving a service needs configuration only, never business code. Private networking, TLS, firewalls, authenticated Redis and database, health checks, graceful shutdown, limits, monitoring, migrations, backups, rollback, separate staging and production. PostgreSQL, Redis and the MinIO console are never public. Web apps never run on development servers. One base Compose file with overrides or profiles. 4 vCPU / 8 GB is an evaluation point; provider, location and budget remain owner decisions. | T-OPS-010, T-OPS-003, T-OPS-005 |
| **Object storage (MinIO)** | MinIO as the S3-compatible store, pinned to a maintained version with the licence reviewed. One storage abstraction (upload, download, metadata, delete, presigned upload and download, existence, health); no MinIO SDK in business modules. Public media and private documents in separate buckets or prefixes; private files only through authorization and short-lived presigned URLs. Validation (size, MIME, content), safe keys, image re-encoding, ownership, quotas, orphan cleanup, lifecycle, backups, audit. Metadata in PostgreSQL. Deployable on any of the three topologies. | T-STORAGE-001, T-CATALOG-003 |
| **Object storage: SeaweedFS instead of MinIO (owner, session 28)** | The open-source MinIO server is archived (GitHub `minio/minio`, last release `RELEASE.2025-10-15T17-29-55Z`; no more security fixes) and MinIO's free "AIStor Free" licence forbids production and commercial use. The owner chose **SeaweedFS** (Apache-2.0, actively released; its documentation confirms presigned URLs, bucket versioning, lifecycle expiry, bucket policies and multipart). The app still speaks plain S3, so another S3 store needs configuration only. Everything else in the MinIO row applies to SeaweedFS. | T-STORAGE-001 |
| **D-024 backups** | Targets unchanged (RPO 15 min, RTO 4 h). Automated PostgreSQL backups with PITR (WAL archiving or verified equivalent), MinIO backup, configuration backup, secret recovery, **encrypted off-site** storage, monitoring, alerts, documented restores and recovery drills. A backup on the same VPS or disk, or only in MinIO on that VPS, is not disaster recovery. Targets are claimed only after a drill. | T-OPS-004 |
| **Branding: Wassel (وصّل)** | One brand, not tied to a city or country. Display defaults: Wassel — وصّل (customer), Wassel Courier — مندوب وصّل, Wassel Admin, Wassel Merchant. **Runtime branding** (names, logos light and dark, favicon, colours, descriptions, support and legal links, company identity, market-specific text) managed in the dashboard with images in MinIO; public endpoint exposes public fields only; apps keep a cached last-known value and a bundled Wassel fallback, and start without the API. **Native identity** (launcher name, icon, launch screen, store listings, application IDs, signing) is build-time and never changed from the dashboard. Repository and package names stay. | T-BRAND-001…003 |
| **Application identifiers** | **Proposed convention, not verified:** `com.wassel.customer`, `com.wassel.courier` (staging `….staging`). Domain, trademark and store availability must be verified and the final identifiers confirmed with the owner before any store or internal-testing publication. Local development keeps the placeholders. | T-BRAND-003 |
| **D-025 PIN (updated defaults)** | 6 digits, 5 wrong attempts, 30-minute validity; online orders and higher-risk cash orders need it; ordinary cash orders per market; re-issue under limits (keeps the attempt budget); deterministic risk rules (cash threshold, new or restricted customer, prior failed deliveries); support-assisted override only. Security bounds stay mandatory. The PIN confirms handover, not cash. | T-DELIVERY-013 |
| **DC-003 checkout** | Address selection resolves country → market → city → service area or zone and keeps the market with the address and cart; ambiguous incompatible markets need an explicit choice; checkout revalidates address, market, coverage and price; an address or market change revalidates the cart and quote and asks for confirmation when needed. **Branch coverage is explicit** (city-wide only when enabled, selected areas or zones, exclusions), applied the same way in browse, cart, quote, checkout, order creation, dispatch, payments and settlement. | T-GEO-008, T-GEO-012 |
| **D-004 / D-017c activation** | Operations manage geography (inactive countries, regions, cities, districts, areas, zones). Finance configures market finance (currency, pricing, commission, cash limits, payouts, settlement, tax). **Commercial activation of a country or market needs SUPER_ADMIN** and passing readiness checks (geography, market, currency, time zone, pricing, cash limits, payouts, payment methods, verification providers, legal and operational items). Never activated on creation. Aden stays the intended first market. Deactivation keeps history and lets refunds, reconciliation and settlement finish. Every activation and deactivation is audited. | T-GEO-011 |
| **International phones and addresses** | E.164 with `libphonenumber-js`; the user selects the country (a default region is only a convenience); verification, login, registration, recovery and changes all work with international numbers; SMS routing per country. Addresses: a typed, country-aware schema (country, region, city, district, street, building, floor, unit, postal code, landmark, extra, coordinates, instructions, contact phone) with per-country visibility and required fields; Yemen emphasises governorate, city, district, landmark, pin, description and contact phone; GCC fields where verified. No generic form builder; no invented statutory rules. | T-GEO-009 |

## Decisions approved 2026-12-06 (session 39)

| Decision | What is approved | Tasks |
|---|---|---|
| **D-011 category precedence** | Commission order, most specific first: branch, merchant, delivery area, city, business category, market. | T-PRICING-004 |
| **D-011 promotions** | A temporary promotional commission replaces the standard rate at its own level only; a merchant or branch with its own agreed rate keeps it. | T-PRICING-004 |

## Decisions approved 2026-12-06 (session 41)

| Decision | What is approved | Tasks |
|---|---|---|
| **D-011 zone-pair fees** | A fee from the branch's zone to the customer's zone ranks below branch and merchant fees and above the customer-zone fee. | T-PRICING-005 |
| **D-011 minimum order** | The platform minimum (market, city or zone) is a floor: the higher of it and the branch's own minimum applies. | T-PRICING-005 |

## Decisions approved 2026-12-06 (session 42)

| Decision | What is approved | Tasks |
|---|---|---|
| **D-011 first slice of pay additions** | Rate-based additions (waiting time at the branch, failed delivery, return trip) plus manual bonuses and adjustments. Justified courier-specific rules, offer-time display of addition rates and reductions are later. | T-DELIVERY-012 |
| **D-011 books** | Additions are recorded and shown to the courier, but not posted to the ledger yet (T-SETTLEMENT-006). | T-DELIVERY-012 |
| **D-011 waiting time** | Waiting is counted from the courier's arrival at the branch to pickup, in whole minutes beyond a grace period set by Finance; no built-in rates (Finance enters every amount). Failed-delivery and return-trip pay is earned only when the courier is not the responsible party. | T-DELIVERY-012 |

## Decisions approved 2026-12-19 (session 52)

| Decision | What is approved | Tasks |
|---|---|---|
| **D-058 party names and the payouts statement filter (R11)** | The owner lifted "no API change" for exactly two additive fields: `partyName` (merchant name or courier display name, nothing else) on the admin settlement reads, and an optional `statementId` filter on the admin payouts list. Anyone with `settlements.read` (Finance; the super admin already sees everything) now sees those names without the merchant or courier management permissions: the owner accepted this on 2026-12-19, as payees must be identifiable to the people who approve and send payouts. No contact or bank details are added; merchant-facing reads are unchanged. | T-SETTLEMENT-004, T-WEB-008 |

## Still open (owner decisions)

The approved architecture no longer blocks development. These remain **production-activation requirements** (session 28, item 20). Development and staging use clearly marked fixtures; production business operations are never activated on invented values.

| Item | Blocks |
|---|---|
| Actual commission percentages, delivery prices, courier payout amounts, market cash exposure limits and compensation rates (D-007, D-009, D-011, D-012) | Production activation of pricing, payouts and cash deliveries |
| Qualified accounting approval of the chart of accounts and posting rules (D-012, D-013) | Real-money operation |
| Verified legal retention periods (D-023) | Irreversible production purges |
| Stripe production eligibility and the marketplace settlement model; production payment credentials (D-018a) | Production card payments (test mode is not blocked) |
| Real SMS and WhatsApp delivery tests on Yemeni operators; provider accounts (D-019) | Production OTP, hence real customer sign-up |
| Production email provider selection and verification | Production invitation codes, email verification and staff password recovery |
| Production map provider accounts (D-020) for address search and routing: which provider per capability, and how its API key is held (the registry stores none, ADR-0025). The map picture needs none (D-067) | Address search and road-distance pricing |
| Final VPS provider, location and budget (D-026). **Approved (owner, 2026-12-26):** production gets its own server; the present AWS server stays staging and is shared with other projects. Provider, size and budget of the production server are open | Deployment |
| Off-site backup store (D-024): S3-compatible, HTTPS, path-style, a separate account from the servers. **Approved (owner, 2026-12-26):** a private Amazon S3 bucket. The bucket, its account and its key are not created yet | Real backups, the production drill and any RPO/RTO claim (T-OPS-004) |
| Policy scopes (DC-001, ADR-0028): confirm that a region beats a market and a merchant beats a delivery area, and that "zone" means the service area (no separate zone entity) | Nothing; built this way until you decide otherwise |
| No-show definition (D-021), as built: a resolved incident with the customer responsible, cause unreachable, wrong address or refused at the door; lifting the block clears failures resolved before it. Confirm, in particular whether a refusal counts | Nothing; built this way until you decide otherwise |
| Final application identifiers and publication identity; domain and trademark availability for Wassel | The first store or internal-testing build |
| Custody transfer after pickup (D-008, D-012), as built: staff record it after the handover (no confirmation by either courier); who is liable for goods lost or damaged around a transfer; whether the first courier earns pay for their part (today: none automatically, Finance can use a manual adjustment); moving cash the first courier holds from other orders (not built); transferring a `FAILED` delivery whose goods the courier still holds (not allowed); a transfer replaces a locked delivery PIN with a fresh code and new attempts | Real-money operation; built this way until you decide otherwise |
| Delivered later by support (D-009), as built: only the courier holding the goods can be recorded as having delivered and collected the cash; the delivery stays `FAILED` while the order is `COMPLETED` (a `FAILED` → `DELIVERED` edge would change the D-005 state machine); it is refused once the branch confirmed the return; the incident stays available for a manual compensation proposal like any resolved one | Nothing; built this way until you decide otherwise |

### Proposed with the online payment lifecycle design (2026-12-11, [ADR-0036](adr/0036-payment-aggregate-and-lifecycle.md)): **OPEN**

Each has a recommended default. Nothing here is implemented as a final business rule; the design keeps each as configuration or a disabled path until you decide. Details are in [`payment-lifecycle.md`](payment-lifecycle.md).

| ID | Question | Recommended default | Blocks |
|---|---|---|---|
| **D-028** Online collection mode | D-005 approves capture before merchant acceptance. Should authorize-at-checkout, capture-at-acceptance also be allowed? It suits partial availability better, because the smaller amount is captured instead of refunded. But it adds authorization expiry, capture failure after acceptance and more provider calls | **Keep capture-at-checkout only.** The policy refuses the other mode until approved | Only the authorize/capture path (S1–S6 do not need it) |
| **D-029** Payment window | How long may an online order stay `AWAITING_PAYMENT` per market, and how long is the grace period during which a capture made before the deadline is still applied? The provider's hosted page has its own minimum lifetime (to be verified) | **30 min window, 5 min grace** (to be confirmed against the provider minimum in S2). No built-in default is seeded until you confirm | Turning on card payments in any market (test mode included) |
| **D-030** Refund that fails after success | D-005 fixes refunds as `REQUESTED → PROCESSING → SUCCEEDED \| FAILED \| UNKNOWN`. Some providers can report that a succeeded refund later failed. Do you approve the extra edge `SUCCEEDED → FAILED`, allowed only from verified provider evidence, which reinstates the refund liability? | **Approve**, provider evidence only, with a reconciliation case. Until then the event opens a case and changes nothing | Automatic handling of that rare event |
| **D-031** Failed refund, alternative disbursement | When a provider refund definitively fails (for example a closed card), how is the customer repaid, given that there is no customer wallet (D-012)? | **One provider retry, then a bank transfer or cash disbursement** recorded with evidence and confirmed by a second person (four eyes). The liability stays open until then | Closing failed refunds (S4/S7) |
| **D-032** Who bears refunds and fees | For refunds after completion, or after a failed fulfilment, who bears the cost (merchant, platform or courier) for each reason, and is commission reversed? Who bears payment processing fees, including fees the provider keeps on refunded or unapplied captures? | **Line-traceable refunds for merchant-caused reasons reverse the merchant allocation and the commission; platform-caused ones are platform expense; processing fees are platform expense in test mode.** Needs commercial and accounting review. **2026-12-24: who pays for wrong or missing items and for refused prepared food is approved (D-074c, D-074d); the rest stays open** | The posting of manual refunds after completion (S4 fails closed until Finance chooses per refund) and fee postings for real money |
| **D-033** Reconciliation thresholds | Backoff schedule, escalation thresholds and the "not found at the provider" rule (minimum age, number of confirmations, four eyes) | **First check 60 s, ×2 up to 1 h, escalate after 8 checks or 6 h; "not found" only after 48 h and 3 confirmations at least 1 h apart, with four eyes** | Nothing; configurable defaults |
| **D-035** Extra online payment edges (**APPROVED 2026-12-11**, owner) | The obligation mirrors its provider attempt. That needs edges the D-005 online diagram does not show: `REQUIRES_ACTION → CAPTURED/UNKNOWN/EXPIRED/VOIDED`, `UNKNOWN → REQUIRES_ACTION/PENDING/EXPIRED/VOIDED`, `PENDING → VOIDED` (the obligation is withdrawn when the order closes before capture; an uncertain attempt is still reconciled). Approve? | **Approve**; marked "proposed" in [order-lifecycle.md §3](order-lifecycle.md#3-payments-owner-payments) | S1 (the online path cannot work with only the D-005 edges) |
| **D-034** Disputes and chargebacks | How are provider disputes handled (evidence submission, who bears the loss, effect on merchant settlement)? | **Out of scope for test mode:** dispute events are stored and open a record-only case. A design is required before production | Production card payments |

Accounting-review questions raised by the design are listed in [payment-lifecycle.md §8](payment-lifecycle.md#8-ledger-posting-matrix-online-flows). Among them: principal or agent for online orders, recognition timing, the proposed account `unapplied_provider_receipts`, and settlement-currency fees. They belong to the D-012/D-013 accounting condition, not to new decisions.

### Proposed with the settlement design (2026-12-11, [ADR-0038](adr/0038-posting-rules-settlements-and-payouts.md)): **OPEN**

Each has a recommended default. Nothing here is implemented as a final business rule: until you decide, the design keeps each one as configuration, a disabled path or a refused value. Details are in [`settlement-lifecycle.md`](settlement-lifecycle.md).

| ID | Question | Recommended default | Blocks |
|---|---|---|---|
| **D-036** Settlement and payout state extensions (**APPROVED 2026-12-11**: recommended default, owner) | D-005 lists these settlement states: draft, pending approval, approved, payout processing, paid, payout failed, payout unknown and voided draft. The design needs some extras. **Statement states:** `PARTIALLY_PAID` (part paid, the rest still due) and `CARRIED_FORWARD` (the unpaid remainder, positive or negative, rolled into the next statement). **Payout edges:** `PREPARED → REJECTED/EXPIRED/CANCELLED`, `APPROVED → CANCELLED` on a material change (for example, the bank account changed), and `SUCCEEDED → RETURNED` when the bank returns a completed transfer. That last edge needs evidence and four eyes; it reverses the posting, and the next statement makes the amount due again. Approve? | **Approve all** | Partial payouts with carried balances (R5/R6) and bank returns (R7) |
| **D-037** Settlement schedule values per market (**APPROVED 2026-12-11**: recommended default, owner) | D-011 approves weekly merchant settlement and weekly courier earnings as pilot defaults, but no cutoff day, time or minimum. Each market's schedule needs: frequency, weekday, local cutoff time, time zone, a delay before statements are built, and a minimum payout | **Aden:** weekly for both. Cutoff **Saturday 00:00, Asia/Aden**, so each statement covers Saturday to Friday. Build **60 min** after the cutoff. **No minimum payout.** Nothing is seeded until you confirm; without a schedule, a market has manual statements only | Automatic statements (R5) |
| **D-038** Courier debts and earnings (**APPROVED 2026-12-11**: recommended default, owner) | After a four-eyes review finds a courier responsible for a cash shortage, the shortage becomes a courier receivable (debt). Courier earnings are a courier payable. May a courier's debt be deducted from their earnings, and how? Cash in hand is never netted against earnings (owner rule) | **Never automatically.** A per-case adjustment, proposed and approved by two people, may recover a reviewed debt from earnings. The courier sees it on their statement. Policy `settlement.courier_receivable_offset` stays off | The recovery template (R8) |
| **D-039** Who confirms a manual payout (**APPROVED 2026-12-11**: recommended default, owner) | D-017b fixes two people: a preparer and an independent approver. A manual bank transfer or cash payout also has an executor (who records the transfer as sent) and a confirmer (who records that it arrived, with evidence) | **The confirmer must differ from the executor**, as for cash refunds (payment-lifecycle §6.4). The confirmer may be the approver. Evidence is required: a bank reference or statement line, or a signed cash receipt | Manual payouts (R6) |
| **D-040** Posting courier pay additions and compensation (**APPROVED 2026-12-11**: recommended default, owner) | In session 42 you decided that additions are recorded but not posted to the ledger until the chart of accounts exists (T-SETTLEMENT-006, now done). Compensation approvals also post nothing. May they post now, under development rules? Rows approved earlier would be back-posted once, without duplicates | **Yes in development and staging**: post at approval, and back-post earlier rows dated today with their original approval time recorded. The production gate still applies. Proposed classification: failed-delivery pay is courier compensation; the other additions are courier cost | R3; settlement statements would otherwise miss these amounts |
| **D-041** Payout fees and methods (**APPROVED 2026-12-11**: recommended default, owner) | Who bears bank or provider fees on payouts: the platform, or the payee by deduction? Which payout methods are allowed in the MVP? How are payee bank details verified? | **The platform bears the fees.** **Methods:** manual bank transfer and cash at an office. Provider payouts come only after an official payout API is verified (D-018a). **Bank details:** proposed by Finance and verified by a second person. Merchant self-service comes later | Payout fees (R7); payout methods (R6) |
| **D-042** Merchants who owe the platform (**APPROVED 2026-12-11**: recommended default, owner) | A merchant can owe the platform, for example commission on merchant-courier cash orders, or refunds after it was paid out. Should the debt be carried into the next statement and netted against later earnings, or collected? When? | **Carry by default.** Finance may record a collection at any time. Policy thresholds for asking the merchant to pay (number of cycles, amount) stay unset until you decide; no amount is invented | Collection follow-up (R6) |
| **D-043** Cash disbursement rounding (**APPROVED 2026-12-11**: recommended default, owner) | Cash refunds and cash payouts in rials must be whole multiples of the market's cash increment (D-003a rounds only order totals) | **Cash payouts** are rounded down to the increment, and the rest stays owed (carried). **Cash refunds** are rounded **up** in the customer's favour; the platform's loss goes to the explicit rounding account. Bank transfers use exact amounts | Cash payouts (R6); cash refunds (payment S7) |

The accounting-review questions raised by this design are in [settlement-lifecycle.md §12](settlement-lifecycle.md#12-accounting-review-questions). They belong to the D-012/D-013 accounting condition, not to new decisions.

---

### Raised during payout and cash refund reviews (2026-12-18): **OPEN**

Nothing here is implemented as a business rule. Until you decide, the code keeps the conservative behaviour named in each row.

| ID | Question | Recommended default | Blocks |
|---|---|---|---|
| **D-044** Cancelling an approved cash refund | A cash refund becomes a liability once a second person approves it ([payment-lifecycle §6.4](payment-lifecycle.md#64-cash-refunds-s7-d-012)). Today it cannot be cancelled before any money moves: an approval made in error can only be closed by recording a disbursement and then rejecting it, and the liability stays in `refunds_payable`. Should an approved cash refund be cancellable before handover, and who decides? | **Allow a four-eyes cancel of a cash refund that has no recorded disbursement**, with a reason. It reverses the liability posting, and the overpayment returns to suspense. Until you decide, no cancel exists | Correcting approvals made in error |
| **D-045** Unattached refund evidence | Cash refund receipts (`REFUND_EVIDENCE`, private storage) may hold customer details. An upload that is never attached to a disbursement is kept indefinitely, and nobody can delete it. How long should unattached evidence be kept? | **Delete unattached evidence after 30 days** with a retention job (D-023 pattern). Attached evidence follows financial record retention. Until you decide, nothing is deleted | Retention of personal data (D-023) |

### Raised during payout provider and adjustment reviews (2026-12-19): **OPEN**

Nothing here is implemented as a business rule. Until you decide, the code keeps the conservative behaviour named in each row.

| ID | Question | Recommended default | Blocks |
|---|---|---|---|
| **D-046** Reach of manual reversals | Finance can reverse a posting with four eyes ([settlement-lifecycle §3.1](settlement-lifecycle.md#31-matrix)). Reversing a posting that another workflow owns (a refund liability, a courier accrual, a reviewed cash shortage) would undo it in the ledger while that workflow still shows it, and would bypass D-044 and D-011. Which postings may a manual reversal undo? | **Adjustments only.** A manual reversal may undo another adjustment, nothing else. Each other workflow corrects its own postings. Manual reversals stay development rules until the accountant reviews them | Widening `REVERSAL` (R8) |
| **D-047** Courier debt recovery beyond current earnings | D-038 allows a two-person adjustment that recovers a reviewed courier debt from earnings. If the recovery is larger than the courier's earnings not yet settled, the rest would carry into later statements, which is an automatic deduction | **Cap at current earnings.** A recovery is limited to the smaller of the reviewed debt and the earnings not yet on a statement; a later recovery needs a new proposal | Recovery above earnings (R8) |
| **D-048** What the courier sees for a recovery | A recovery appears on the courier's statement as a negative line. Should it show a readable label, the staff-written reason, and send a notification? | **A fixed readable label, no staff reason** (the reason may name other people), and the normal statement notification | Courier statement view (R10) |
| **D-049** Adjustment evidence | Adjustments may attach a private evidence file. How long is it kept, and may a proposer withdraw their own proposal? | **Keep evidence as long as the ledger record** (financial record; excluded from D-045 cleanup). **A proposer may withdraw** an open proposal; it stays recorded as withdrawn | R8 evidence retention, withdrawal |
| **D-050** Payout provider accounting | For a future payout provider: a prefunded provider balance probably needs its own clearing account instead of `bank_clearing` (N12, N14). How are amount mismatches and contradictory provider evidence resolved (post the observed amount, post the difference to which account, or reverse)? Is a fee charged on a bank return, and is the payout fee reversed? | **Decide with the accountant before any real payout provider.** Until then nothing is posted for a mismatch or contradiction; a case is opened for Finance. The fake test provider credits `bank_clearing` | Any real payout adapter (D-018a) |
| **D-051** Payout fee controls | A confirmed payout fee posts N14 and cannot be undone except by an adjustment. Who may record it? | **A second person:** the recorder is not the person who sent the payout, and the fee cannot exceed the payout amount | N14 (R7) |
| **D-052** Destination after a bank return | After a returned payout, the amount is due again. Should the bank account be blocked before it is paid to the same account again? | **Mark the destination for re-verification**: the next payout needs a verified destination again. **Approved as a development rule (owner, 2026-12-30, D-173).** The recommendation applies: the account is verified again before the next payout. Policy `settlement.destination_after_return`, on by default (T-SETTLEMENT-007) | R7 returns |
| **D-053** Fake payout provider outside development | May the fake payout provider run on a staging server? | **Yes, only with its own webhook secret set**, never in production | Staging setup |
| **D-054** Reconciliation timings | `settlement.reconciliation` uses the development values proposed in D-033 (check cadence, escalation after N checks or seconds, "not found" minimum age and confirmations). | **Keep the D-033 values** until operations sets its own | Production payouts |

### Raised during the online posting rules review (2026-12-19): **OPEN**

Nothing here is implemented as a business rule. Until you decide, the code keeps the conservative behaviour named in each row.

| ID | Question | Recommended default | Blocks |
|---|---|---|---|
| **D-055** Production posting gate and captured money | Online captures (P1, P2) and completions (P3) now go through the posting-rule registry. When a production gate is switched on, a market whose rules are not approved would refuse a capture, although the provider has already taken the customer's money. May the gate ever refuse a capture? | **Never refuse money already taken.** Captures and provider fees always post; the gate applies to business postings that can wait (completion, settlement, adjustments) **Approved as a development rule (owner, 2026-12-30, D-173).** The recommendation applies: a capture and its provider fee are never refused by the gate | Switching on the production posting gate |
| **D-056** Online orders delivered by the merchant's own courier (P3m) | The draft rule credits the merchant with the goods, less commission, plus the delivery fee, and books no gross sale or delivery revenue for the platform (agent model). It keeps P3's check that the prepayment equals the order total, with no service fee or tax. Is that the right accounting? | **Agent model as drafted**, confirmed by the accountant before the rule is wired (it is registered but nothing posts it) **Approved as a development rule (owner, 2026-12-30, D-173).** Agent model: only the commission is income of the platform | Wiring P3m (payment S6 / T-DELIVERY-011) |
| **D-057** Provider payouts to the platform (P12) | When a payment provider pays the platform, is the payout recorded net of its fees (as drafted) or gross with a separate fee line, and which reference identifies it? | **Decide with the provider choice (D-018a).** P12 stays registered and unused until then **Approved as a development rule (owner, 2026-12-30, D-173).** The payout is recorded at the net amount received, because fees are already recorded at capture. The reference that identifies it is decided with the provider | P12, any provider payout feed |
| **D-059** Step-up on more staff actions | D-002c does not clearly cover: staff order cancellation (can refund automatically), incident resolution, handover confirmation, lifting a cash block, suspending accounts, courier approval and suspension, merchant and branch administration, geography and activation, operations, branding and map policies, notification drafts, failed-job retry, retention holds ([list](authorization.md#step-up-decisions-left-open)). Which should ask for recent authentication? | **Order cancellation, courier approval, account suspension and activation, market and country activation**; the rest stay as they are | None; they work without it today |
| **D-060** Provider fee on an unapplied capture | When a capture is not applied because its amount does not match (P11a), the provider may still charge a fee. Is that fee posted (P2)? It is recorded today but not posted. | **Ask the accountant** with the D-013 review **Approved as a development rule (owner, 2026-12-30, D-173).** The fee is posted as a processing expense | Accounting review |

### Raised by the security self-review (T-SEC-004, 2026-12-22): **partly decided**

D-061a to D-061c were approved on 2026-12-23 and are built as far as their rows say; D-061d to D-061f are open ([security review](security-review.md)).

| ID | Question | Recommended default | Blocks |
|---|---|---|---|
| **D-061a** Second factor for merchants and couriers (**APPROVED 2026-12-23**, owner) | Merchant, customer and courier accounts sign in with a password alone. Who else needs a second factor, and by what means? | **TOTP required for merchant owners** (built, T-AUTH-022), offered to other merchant members. Couriers: a code to the verified phone at sign-in from a new device, **not built: it waits for the SMS provider**. Customers: not for now | The courier part waits for D-019 |
| **D-061b** Recent sign-in before changing sign-in settings (**APPROVED 2026-12-23**, owner) | A signed-in session could enrol a second factor, and change phone or email with the password only | **Built (T-AUTH-022):** recent authentication (password, and the second factor where one exists) for enrolment and for phone or email changes, plus a notification to the old contact | — |
| **D-061c** Reset of a lost second factor (**APPROVED 2026-12-23**, owner) | With the recovery codes gone, the account is locked for good. Who may reset the factor, on what proof? | **Built (T-AUTH-022):** a super admin, never for themself, after identity proofing equal to enrolment (in person, by a known manager, or against the onboarding documents), with a reason, an audit row, all sessions ended and the user told | — |
| **D-061d** Time frames for dependency fixes | How fast must a vulnerable dependency be patched? | For production dependencies, from publication of a fix: **critical 2 days, high 7, moderate 30, low at the next monthly update**; an advisory left open is recorded with its reason | ASVS 15.1.1, 15.2.1 |
| **D-061e** Malware scan, log and alert service, secrets manager. **Alert channel decided (owner, 2026-12-26): email, through monitoring on the server (ADR-0052).** The rest is open | Each is a new service with a cost, and one may be a third party that receives documents or logs. | **Choose with the hosting decision (D-026):** self-hosted scanner for uploaded documents before the pilot; the host's managed log store with alerts on `security.access_refused` and `app.errors`; the host's secrets manager if it has one, else root-only env files with a written rotation procedure | ASVS 5.4.3, 16.4.3, 13.3.1 |
| **D-061f** Encryption between services | Traffic between the proxy, the applications, PostgreSQL, Redis and storage is plaintext inside the deployment. | **Accept in writing for topology A** (one host, private Docker network); **require TLS or WireGuard whenever services are on separate hosts** | ASVS 12.3 |

### Raised while building customer tracking (T-MOBILE-004): **OPEN**

| ID | Question | Recommended default | Blocks |
|---|---|---|---|
| **D-062** Telling courier and customer about live location | The courier app now says on the active delivery: "The customer sees your position while the order is on the way to them." (Arabic: «يرى العميل موقعك أثناء توصيل الطلب إليه.»). Is this wording approved, and are the engineering defaults of `delivery.tracking` (on, from `EN_ROUTE`, hidden after 60 s, updates every 10 s, 4 decimals) right? | **Keep the wording and defaults**, reviewed with the location-consent questions before production | Owner and legal review before production |

### Raised while building cash order limits (T-ORDER-010): **OPEN**

| ID | Question | Recommended default | Blocks |
|---|---|---|---|
| **D-063** Fraud restriction and unresolved financial obligation | D-021 lists both as optional conditions for cash orders, but neither is defined: who records a restriction and on what evidence, and which debts count (and when they clear)? Nothing is built for them. The value and frequency limits exist and are off until you enter amounts | Define them after the pilot shows what Operations actually sees; until then use the no-show block and the limits | Nothing |

### Raised while finishing courier pay, incident evidence and message delivery (session 54): **OPEN**

| Decision | Question | Recommendation | Blocks |
|---|---|---|---|
| **D-064** Reversing courier pay that is in the ledger | Since D-040 every approved addition is posted at once, so the new reversal reaches only additions that are not posted. Which entry reverses a posted one, before and after it is on a settlement statement or paid out, and may it leave the courier owing money? | A reversing entry with a second approver, refused once the addition is on a statement; decide the paid-out case with the accountant | T-DELIVERY-012 |
| **D-065** WhatsApp before SMS | WhatsApp gives no verifiable "this number has no WhatsApp" answer at sending time, so a customer without it may get no code if WhatsApp is first. May it be first anywhere, for example with a resend that uses SMS? | **DECIDED (owner, 2026-12-22): SMS first.** WhatsApp may only follow SMS in a chain | Nothing |
| **D-066** Photo picker in the courier app | Attaching a photo to an incident needs a camera or file picker package in the app | **APPROVED (owner, 2026-12-22):** `image_picker` | Photo upload in the courier app (T-DELIVERY-014) |
| **D-067** Map tiles for the launch | Which source for the map picture: a paid provider (account, key, monthly cost, sees every viewed area) or our own files made from OpenStreetMap data? | **DECIDED (2026-12-22):** the owner asked to start the recommended option, our own files for Aden ([ADR-0045](adr/0045-self-hosted-map-tiles.md)). To confirm before launch: attribution text, terms of the free data builds, names and boundary lines shown ([maps.md](maps.md)) | Nothing |

**Open (T-MERCHANT-009):** an applicant has a phone account, and the merchant console signs in with email and password (D-002). The app therefore asks them to add and confirm an email first. Should the console also accept a verified phone number?

### Raised while building home banners (T-CONTENT-001): **OPEN**

| ID | Question | Built until then (the cautious choice) | Blocks |
|---|---|---|---|
| **D-085** Who publishes banners | D-070 says "staff" and names no role. May anyone else than Super Admin and Operations manage them, and does a banner need a second person's approval before it shows? | `banners.manage` for Super Admin and Operations, one person, every change audited. No step-up: a banner changes no money or access | Nothing |
| **D-086** How many banners | Is there a limit per market? | At most 100 banners that are not removed, a technical bound. No limit on how many run at once | Nothing |
| **D-087** A banner that leads nowhere from here | A store that is closed for now or busy is still listed, so its banner shows. A banner for a kind with no store at the customer's address is hidden. Is that right, and may a banner have no link at all? | As described; a banner without a link shows to everyone the market serves | Nothing |
| **D-088** One picture or one per language | The text inside a picture is in one language. Do banners need an Arabic and an English picture? | One picture, with the alternative text in both languages, as for every other picture in the product | Nothing |

### Raised with the design system (session 55, [`design-system.md`](design-system.md)): **OPEN**

Called D-068a to D-068d in commits before 2026-12-24; renumbered because D-068 is the kinds of store.

| ID | Question | Recommendation |
|---|---|---|
| **D-073a** Look | **Approved by the owner (2026-12-23):** warm orange (`#FF5A00`, `#D13B00`), burgundy and cream, the font Readex Pro and rounded photo tiles, after the first proposal (cobalt) was rejected | The customer app uses it without a dashboard setting (T-DESIGN-002). Have the closeness to talabat's orange checked for trademark risk before launch |
| **D-073d** Logo | **DECIDED (owner, 2026-12-23): the bag**, with the road wordmark | Trademark check before anything is printed or published (T-BRAND-003) |
| **D-073b** New features without new money rules | Search in the app, store logo and cover, reorder, favourites, public merchant application, merchant sales summary? | **Search and store pictures: approved by the owner and built** (T-DESIGN-006, T-CATALOG-006, T-MERCHANT-008, T-MERCHANT-010). Merchant applications are built (T-MERCHANT-009); reorder and favourites are approved in D-070. The **merchant sales summary** was approved by the owner on 2026-12-27 and is built (T-MERCHANT-011); a similar page for staff follows (T-WEB-020) |
| **D-073c** New features with money or scope | Offers and vouchers (who pays), subscription, promoted stores, courier tips, more services, wallet and points? | Offers are decided in D-071 and built, more kinds of store in D-068; there is no wallet (D-070). Subscription, promoted stores, tips and points are open; recommended: after launch |

## Engineering decisions taken without approval (reversible; recorded as ADRs)

| ID | Decision |
|---|---|
| [ADR-0001](adr/0001-record-architecture-decisions.md) | Record decisions as ADRs |
| [ADR-0027](adr/0027-step-up-authentication.md) | Step-up window defaults to 15 minutes; which actions are gated |
| [ADR-0036](adr/0036-payment-aggregate-and-lifecycle.md) | Proposed design for online payments. Obligation plus attempts, with the obligation amount frozen and reductions made as refunds. Stripe Checkout Sessions created synchronously after the attempt is persisted. A verified webhook inbox processed in the worker. Four-eyes refund proposals kept separate from the D-005 refund machine. Reconciliation with no manual success. New permissions `payments.read`, `refunds.propose`, `refunds.approve`, `payments.reconcile` (role mapping reversible). Proposed account `unapplied_provider_receipts` (accounting review) |
| [ADR-0038](adr/0038-posting-rules-settlements-and-payouts.md) | Proposed design for posting rules, statements and payouts. **Posting rules:** a code registry of versioned rules; administrators cannot author logic; the rule version is stored beside the permanent ledger key, never in it. **Statements:** each ledger entry is claimed once by a statement (primary key), plus an exclusion constraint on statement periods; remainders are carried forward; merchant positions are normalised (offset) at approval. **Payouts:** database counters reserve payout amounts; four eyes at every step; nothing is posted before confirmation; UNKNOWN is reconciled. **New permissions:** `settlements.*`, `payouts.*`, `payout_destinations.manage`, `ledger.adjustments.*` (role mapping reversible). New module `settlement` |
| [ADR-0025](adr/0025-map-provider-registry.md) | Map providers are a policy; the new `maps.manage` permission is SUPER_ADMIN only; no provider keys are stored |
| [ADR-0028](adr/0028-policy-scopes.md) | New policy scopes; precedence courier, branch, merchant, delivery area, city, region, market, country, platform; the delivery zone scope is the service area |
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
| [ADR-0012](adr/0012-policy-configuration.md) | Database-backed business policies: one append-only revisions table, typed registry, scope precedence, no cache (implements DC-001, DC-004) |
| [ADR-0013](adr/0013-mobile-workspace-and-dart-client.md) | Mobile: Dart pub workspace (no Melos), Dart client generated by swagger_parser and not committed, shared session layer with single-flight refresh |
| [ADR-0014](adr/0014-realtime.md) | Realtime: Socket.IO gateway in the API at `/api/v1/socket` with the Redis adapter, worker fan-out from the outbox through the Redis emitter, single-use web tickets, server-assigned rooms, minimal payloads and REST resync |
| [ADR-0015](adr/0015-in-app-notifications.md) | In-app notifications: written by transactional outbox handlers (exactly once per event), one row per recipient and application, type plus minimal ids (clients render the text), only `read_at` changes; who is notified is a reversible product choice in one pure function |
| [ADR-0016](adr/0016-courier-pay.md) | Courier pay rules in the delivery module (zone > city > market; fixed or base + per km, distance part rounded half up); pay stored on the offer and copied at acceptance, never changed; no rule → not offered, escalated, manual assignment refused; market activation needs a market rule; managed with `policies.finance.manage` |
| [ADR-0017](adr/0017-cash-reconciliation.md) | Courier cash close (counted = handover, rest = remittance shortage with a reason, in suspense); four-eyes review of shortages by user id (propose → a different person approves or rejects; courier responsible or write-off); unsettled shortages count toward the cash limit; daily per-courier records in the courier's city day, flags only; policy `courier.cash_remittance` default 24 h |
| [ADR-0018](adr/0018-delivery-pin.md) | Delivery PIN (D-025): issued when the customer asks, returned once, stored only as an HMAC; re-issue replaces the code and keeps the attempt count; wrong codes counted in their own transaction; handover confirmed with the cash in the delivered transaction; audited support confirmation; required for online orders and cash at or above `delivery.pin_cash_threshold` (off by default), fixed at delivery creation |
| [ADR-0019](adr/0019-staff-order-cancellation.md) | Staff cancellation before pickup in one transaction (order → delivery: offers withdrawn, courier released, PIN void; stock RELEASE or WRITE_OFF as an explicit choice; cash voided; D-007 record `order_cancellations`, compensation flagged for review, no amount; audit); online orders refused until refunds; **permissions (engineering choice): `orders.read` for Operations, Finance, Support; `orders.cancel` for Operations, Support**; order monitor with reference/phone search, contact only in the audited detail |
| [ADR-0020](adr/0020-existing-account-invitations.md) | Existing-account merchant invitations (D-022, T-AUTH-019): two public steps on the invitation page (password of the account holding the invited email, checked like a login with the shared lockout; then an `ACCEPT_INVITATION` code to that email), no session issued; one transaction consumes the invitation and the code, marks the email verified and grants the membership; every acceptance path re-checks merchant status, branch scope and the inviter; the signed-in path needs a verified email. **Engineering choice:** TOTP is not asked at acceptance (no session is created; merchant-web sign-in still enforces MFA). **Production needs an email provider (open)** |
| Session 28 | Branding (T-BRAND-001) is the policy `platform.branding` in the ADR-0012 system (no second configuration system), with a dedicated console page because it holds text, colours and files; permission `branding.manage` (SUPER_ADMIN only, engineering choice); public `GET /branding` maps explicit public fields only. The default colours (#0F766E, #0F172A, #F59E0B) are a starting palette, not approved brand colours |
| Session 28 | Object storage implementation ([ADR-0022](adr/0022-object-storage.md)): one `ObjectStorage` port with an S3 adapter (AWS SDK 3.1178.0); upload as presigned PUT to `pending/`, then a server check of size and real type before the file is stored; public and private buckets; new permission `branding.manage` (SUPER_ADMIN); courier documents readable by their owner and Operations (audited). Not yet: image re-encoding (EXIF stripping), malware scanning, quotas |
| Session 28 | Production web runtime and deployment ([ADR-0021](adr/0021-vps-deployment.md)): the TanStack Start build served by **srvx 1.0.8** (Nitro is still an RC); Caddy 2.11.9 with automatic HTTPS; one Compose base plus data overlays for topologies A and B; one secrets file per service; the API trusts forwarded client addresses by network range (`TRUST_PROXY_SUBNETS`) and the consoles forward them |
| Session 28 | New permission `markets.activate` (SUPER_ADMIN only) for activating or deactivating a country or market, with a required reason, as the owner decided (D-004, D-017c). Readiness now also requires a verification code provider (`OTP_PROVIDER` not `disabled`), so production markets stay inactive until a real SMS provider exists (D-019). Not checked automatically: legal and operational prerequisites (the reason records the decision) and an active city (cities can only be active under an active market) |
| Session 13 | New permissions: `couriers.manage` (Operations, SUPER_ADMIN) for courier applications and status; `deliveries.manage` (Operations, Support, SUPER_ADMIN) for escalations and incidents; `courier.work` for the COURIER role. |
| Session 13 | Delivery depends on ordering only through `OrderFulfilmentPort` (ordering implements it), so the modules never import each other in a cycle. Lock order everywhere: order row, then delivery row, then courier row. |
| ~~Session 13~~ | ~~Permissions follow the account's roles, not the client the session came from.~~ **SUPERSEDED by DC-002 (session 15):** sessions are scoped to their application. |
| ~~Session 12~~ | ~~Store coverage: a customer point is served by the branches of every active city with an active service area covering it.~~ **SUPERSEDED by DC-003 (session 15):** market isolation and deterministic resolution. |
| Session 16 | DC-003 interpretation: where markets overlap, **browsing** requires an explicit market (409 `MARKET_AMBIGUOUS` + `GET /coverage`), while at **checkout** the customer's choice of a branch is the explicit resolution: the quote requires the address to be covered by that branch's own city, and the order, payment and delivery keep that branch's market. A branch serves all active areas of its city until branch delivery zones exist (T-GEO-008). Reversible; tell us if checkout should also ask. |
| Session 29 | Branch coverage (DC-003, T-GEO-008) as built: coverage is per branch and explicit. Branches that existed before were set to city-wide, which is what they served; new branches serve nobody until Operations choose city-wide (with exclusions) or selected areas, and cannot be opened before that. Areas must be in the branch's own city. An optional maximum distance (straight line) applies on top. The fee zone is the most specific area the branch serves. Placed orders keep their snapshot: a later coverage change never moves them. Reversible: tell us if branches should also serve areas of neighbouring cities, or if merchants should edit their own coverage |
| Session 19 → 20 | **Owner answer (session 20): customers may browse and fill a cart before confirming their phone.** A verified phone is required only to place an order (D-021); checkout sends the user to verification and returns to checkout, and the server refuses with `PHONE_NOT_VERIFIED`. Right after registration the verify screen still shows first (the code is on its way), with "Later". Arabic stays the default language unless the device's language is English. |
| Session 17 | Countries and regions are managed under `geo.manage` (Operations and SUPER_ADMIN), like cities. Activating a new country could instead be reserved to SUPER_ADMIN; tell us if you want that. Country dial codes and languages are stored data only: phone parsing still uses `DEFAULT_PHONE_REGION`, and there are no per-country address rules yet. |
| Session 12 | `409 QUOTE_CHANGED` names the fresh quote in the standard error envelope (`details: [{field: "quoteId", issue: <id>}, {field: "reason", issue: "changed"\|"expired"}]`) instead of embedding the quote, so the envelope (ADR-0004) stays unchanged; clients read it with `GET /checkout/quotes/:id`. |
| Session 12 | Merchant reject reason codes (`OUT_OF_STOCK, TOO_BUSY, CLOSING, CANNOT_PREPARE, OTHER`) are UX categories for reporting, not compensation rules. |
| Session 12 | New permission `pricing.manage` for delivery-fee and commission rules, granted to FINANCE and SUPER_ADMIN (least privilege; Operations does not get it). Reversible: change the role mapping in `permissions.ts`. |
| Session 40 | Compensation (T-DELIVERY-014), engineering choices, reversible: `compensation.read` for Operations, Finance, Support; `compensation.manage` for Finance and SUPER_ADMIN; manual amounts only; the party held responsible is not compensated and UNDETERMINED blocks a proposal; approval does not post to the ledger (waits for the D-013 accounting review, T-SETTLEMENT-006). **Open:** compensation rates and per-reason rules; the brief's incident category list is not in the repository (the 8 D-009 causes are used). |

### Raised while building favourites and order again (T-MOBILE-011): **OPEN**

Each has the cautious choice in place; all are reversible.

| Question | In place now |
|---|---|
| May a customer order an unfinished order again? | No: only finished orders (422 `ORDER_STILL_OPEN`) |
| Items removed before acceptance: does "order again" add them back? | No: it repeats what the order ended with |
| Does "order again" add to a cart from the same store, or replace it? | It replaces, after the customer confirms. Adding one item at a time still adds |
| A product whose size or choice is gone: add it without it? | No: the line is left out and named |
| How many favourite stores may a customer keep? | 100, a technical bound |

## Growth phase (2026-12-23)

The owner's words: "take best decision you see. And improve the idea. I wanna the platform to be big like Talabat and can I add the restaurants, shops, markets, and anything I want, pharmacy, and home food". Plan and order of work: [`growth-plan.md`](growth-plan.md).

| ID | Question | Decision or recommendation | Status |
|---|---|---|---|
| **D-068** Kinds of store | The plan's first phase allows restaurants and groceries only (plan §1, §2.2). May the platform carry other kinds? | Any kind. A kind is data that the owner manages in the admin console and switches on per market; the two existing kinds keep their behaviour | **Approved** (2026-12-23). Supersedes the plan's scope on this point |
| **D-069** Regulated kinds (pharmacies) | When may a pharmacy open? | Built but switched off. Switching a regulated kind on in a market needs a super admin, a fresh sign-in proof and the reference of the legal approval; the store's licence is checked first; prescription medicines are not sold (D-072). Enforced by T-CATALOG-005: a product marked `requiresPrescription` is refused at cart, quote and order (422 `PRESCRIPTION_REQUIRED`); the merchant may set the mark, only platform staff clear it, with a reason. The mark is the seller's own declaration, so staff must review a pharmacy's product list before it opens (nothing detects a missing mark): admin console, the merchant's page, "Products" on the branch row, where staff can also set the mark | **Approved** (2026-12-23) as a rule of the software. What the law requires is **not** confirmed |
| **D-070** Growth features | Which features follow store types? | Category home, search, store pictures, favourites and order again, store applications, catalogue import, banners, later-time orders, in the order of `growth-plan.md` | **Approved** (2026-12-23, "take best decision"). No customer wallet |
| **D-071** Offers and promo codes | Who pays for a discount: the platform, the store, or both? Is commission taken on the price before or after it? | The platform pays for platform codes, the store pays for its own offers, never both on one order at first; commission on the price after a store's own offer and before a platform code; each code has a budget, an end date and a limit per customer. Amounts, budgets and limits are settings | **Approved** (2026-12-23, "use your discount plan"). The accountant still confirms the ledger postings, which stay development rules until then (D-055, T-REQ-005) |
| **D-072** Medicines on prescription | May they be sold and delivered, who checks the prescription, and how long is its picture kept? | Not at launch. Items sold without a prescription first, after legal advice | **Open.** Needs legal advice |

## Accounting review choices (2026-12-24)

The owner made these choices during steps 1 to 5 of a draft accounting review. The review was written by an AI assistant. **It is not an accountant's approval:** every posting rule stays a development rule (D-055, T-REQ-005), and a licensed accountant must confirm the entries. No amounts are approved.

| ID | Choice | Decision | Status |
|---|---|---|---|
| **D-074a** Platform promo codes in the books | An expense, or a reduction of income? | They reduce the platform's income on that order, down to zero. Anything above that is a marketing expense. Recognised at delivery. Who pays does not change (D-071) | **Approved by the owner.** Accounts and entries wait for the accountant. Today the whole amount is `expense_platform_discount` (T-PROMO-002) |
| **D-074b** Platform codes at stores with their own courier | May a code be used where the store keeps the cash? | Not at a store that may deliver with its own courier (`STORE_ONLY` or `STORE_FIRST_THEN_PLATFORM`), until the store contract allows set-off | **Approved by the owner.** The system refuses it since session 58 (T-PROMO-002); orders placed before keep their discount |
| **D-074c** Wrong or missing item after delivery | Who pays? (part of D-032) | Four results, with photo evidence and a maximum amount. **Store at fault:** the store pays. **Platform or its courier at fault:** the platform pays, and two people review the courier. **Claim not proved:** nobody pays. **Cause unknown:** the platform may pay a small goodwill amount. (First recorded as "the store, otherwise the platform"; replaced the same day, because that also covered false claims) | **Approved by the owner.** Open: the amounts, the time limit to complain, whether commission is returned, and the entries (T-PAYMENT-009) |
| **D-074d** Customer refuses prepared food | Is the store paid? (part of D-032, D-009) | The platform pays the store only with proof that it prepared the food, up to a maximum, and not for repeated cases. Two people still approve each payment. The same for food prepared before an order is cancelled. Not at stores that use their own courier, unless the platform caused the cancellation | **Approved by the owner.** Open: the maximum, what counts as repeated, and the entries (T-DELIVERY-014) |
| **D-074e** Where office cash is deposited | A bank, an exchange company, or both? | One bank licensed by the Central Bank in Aden, not both kinds. Al Qutaibi Islamic Bank or another | **Approved by the owner; the bank is not chosen.** Its licence, company account, deposit limits, statement file and two-person approval must be checked first (T-SETTLEMENT-008) |
| **D-074f** Change money for couriers | Does the platform give couriers cash for change? | Not at launch. Couriers bring their own small change, declare it at the start of the shift, up to a maximum. If it is stolen, the platform repays up to the declared amount, with a police report and two people's approval | **Approved by the owner.** Open: the maximum, and whether the law lets the platform require it (lawyer). Declaring it is built (session 58) and stays off until Finance sets a maximum in `courier.own_change` |
| **D-074g** Courier tips | May a courier keep one? | Yes, when the customer clearly gives it. It is not the platform's money and has no entry in the books. Any other extra cash is an overpayment | **Approved by the owner.** The customer confirms it in the app since session 58; the time to answer (72 hours) is a development value |
| **D-074h** Order cash box | May company costs (rent, salaries) be paid from it? | No. Money moves between the order books and the company books only as a recorded transfer | **Approved by the owner.** The account and entries wait for the accountant (T-SETTLEMENT-008) |
| **D-074i** Time to complain | How long after delivery may a customer report a wrong or missing item? | 24 hours for food, 3 days for other goods. For defects, what the law says | **Approved by the owner.** The lawyer confirms the period for defects (T-PAYMENT-009) |
| **D-074j** Delivery fee and second trip | Whole order wrong: is the delivery fee returned? Who pays to bring a missing item? | The fee is returned, and the party at fault bears it. The party at fault also pays the second trip, never the customer. Sending the missing item is offered before a refund | **Approved by the owner.** The entries wait for the accountant; charging a store needs a contract clause (T-PAYMENT-009) |
| **D-074k** How a cash refund reaches the customer | Office, bank transfer, or a courier? | At launch: cash at the office or a bank transfer. Brought by a courier: soon after launch | **Approved by the owner.** Refund cash held by a courier needs its own rule |
| **D-074l** When stores are paid | At once after the week closes, or later? | 3 days after the week closes, so that most complaints arrive first. Adds to D-037, which has no waiting time | **Approved by the owner.** Enforced since session 58 where the store schedule has `payoutWaitDays` (T-SETTLEMENT-007); the Aden command sets 3 days |
| **D-074m** Wrong courier pay | May recorded pay be reduced? (part of D-064) | Only for a proved mistake, with two people and proof; the courier is told first. Accepted pay is otherwise never reduced (D-011) | **Approved by the owner.** `adjustment.courier_pay_reduction` stays blocked until the accountant confirms the entries (T-DELIVERY-012) |
| **D-074n** Goodwill on store-courier orders | May the platform pay the customer a goodwill amount there? | No | **Approved by the owner** (T-PAYMENT-009) |

Unchanged: a courier's cash shortage waits in suspense until two people review it (D-012).

## Tax and documents (2026-12-25): **OPEN**, except D-078

Raised by step 6 of the draft accounting review ([tax and documents](accounting-review-step-6-tax.md)), written by an AI assistant. Only D-078 is approved: no tax is calculated, and no account or posting rule changed.

| ID | Question | Recommended default | Blocks |
|---|---|---|---|
| **D-075** Sales tax | Does tax apply to the platform's commission and delivery fee, or to stores' sales it takes orders for; at what rate; and must the platform register? | **Calculate no tax until the accountant answers questions 1 to 6 in writing.** Then build tax on the platform's own supplies only, switched off until turned on | Real-money launch; tax accounts and new rule versions |
| **D-076** Prices and tax | Do customer prices include tax, and is tax on commission added to the agreed rate? | **Customer prices include tax; commission plus tax in the store contract** | Store contract wording, price display |
| **D-077** Tax documents | Which invoices and credit notes are issued, by whom, in whose name, with what numbering? | **Platform invoices its commission and delivery fee; numbered credit notes; a series per issuer, market and type** | Invoices and credit notes |
| **D-078** Unique order number | The receipt number is six characters of the order identifier and is not guaranteed unique. Give orders a unique number? | **Yes, before launch. Approved by the owner on 2026-12-25** (T-ORDER-015). It is an order reference, not a tax invoice number (D-077) | Nothing; reliable reference on receipts and support |

## Catalogue import (session 59, T-CATALOG-007)

Product rules that D-070 does not settle. The software takes the careful choice until the owner decides.

| ID | Question | Current behaviour | Status |
|---|---|---|---|
| **D-080** Sizes and choices by file | May a file add or remove the sizes or choice groups of a product that already exists? | No. It can change a size's name, Arabic name and price (which the portal's product form cannot yet do), and can create a new product with its sizes. Adding a size changes what is sold and stocked, so it is refused | **Open** |
| **D-081** Price of a new product with sizes | The portal asks the seller for a product price besides the sizes. A file has no row for it | The lowest size price | **Open** |

## Orders for a later time (T-ORDER-011): **APPROVED**

Raised by the [rules proposal](scheduled-orders-proposal.md), which gives the options for each. **The owner approved every recommendation on 2026-12-25.** Nothing is built yet. All numbers are settings.

| ID | Question | Recommended default | Status |
|---|---|---|---|
| **D-100** How far ahead | How far ahead may a customer order, and with how little notice? | Up to 3 days; at least 2 hours, a store may require up to 24 | **Approved** (owner, 2026-12-25) |
| **D-101** Window or exact time | Does the customer pick a time window or a minute? | One-hour windows | **Approved** (owner, 2026-12-25) |
| **D-102** Who switches it on | Which stores offer it? | Allowed per market and kind of store by the owner; then the store switches it on, off by default | **Approved** (owner, 2026-12-25) |
| **D-103** When the store accepts | At once or on the day? | Within 30 minutes (of next opening, if closed), never later than it can still be made; no answer expires the order | **Approved** (owner, 2026-12-25) |
| **D-104** Refusing after acceptance | May the store cancel an accepted order? | Only through support, as today | **Approved** (owner, 2026-12-25) |
| **D-105** Changed price or offer | Which price and discount apply? | Fixed at ordering; a code or offer that ends before delivery still counts | **Approved** (owner, 2026-12-25) |
| **D-106** Stock and portions | Stores that count stock, and daily portions for home food? | First version only stores without counted stock; daily portions later | **Approved** (owner, 2026-12-25) |
| **D-107** Orders per window | How many orders may one window take? | 5 by default, set by the store | **Approved** (owner, 2026-12-25) |
| **D-108** Hours, holidays, later closure | What if the store closes or is paused after the order? | Only windows inside opening hours; ordering allowed while closed now; a closure or pause cancels nothing by itself, the store and staff see the orders | **Approved** (owner, 2026-12-25) |
| **D-109** Customer cancellation | Until when, and is there a fee? | Free until accepted, then until 2 hours (or the store's longer notice) before the window unless cooking started; then support; no fee | **Approved** (owner, 2026-12-25) |
| **D-110** Courier search | When, and what if nobody is found? | About 40 minutes before the window; flag to Operations; no automatic cancellation | **Approved** (owner, 2026-12-25) |
| **D-111** Cash and no-show risk | Who may order for later with cash? | Customers with at least 1 completed order; existing value limit and no-show block apply | **Approved** (owner, 2026-12-25) |
| **D-112** Open orders per customer | Do later orders use the D-021 limit? | A separate allowance of 1 (2 if established); changes D-021 | **Approved** (owner, 2026-12-25) |
| **D-113** Card payment timing | When is a card order paid? | First version cash only; when cards go live, pay at ordering with a full refund if it ends in time | **Approved** (owner, 2026-12-25) |
| **D-114** Store debt limit | What happens to placed orders when a store passes its limit? | No change: placed orders are delivered | **Approved** (owner, 2026-12-25) |
| **D-115** Order again | Is the time copied? | No: chosen again at checkout | **Approved** (owner, 2026-12-25) |
| **D-116** Reminders | How do the store and customer learn that something is due? | Portal alerts, a staff list and customer notifications now; SMS to stores when a provider exists | **Approved** (owner, 2026-12-25) |

## Security findings follow-up (session 59, T-SEC-004): **APPROVED**

**The owner approved every recommendation on 2026-12-25** ([security review](security-review.md)).

| ID | Question | Decision | Status |
|---|---|---|---|
| **D-095** Courier's incident reference after sign-out | The courier app keeps the reference of its last incident report (delivery and store name) on the phone after sign-out, so photos can be added later. Clear it at sign-out, at the cost of that? | Cleared when the session ends, for whatever reason; photos must be added before signing out. **Built** | **Approved** (owner, 2026-12-25) |
| **D-096** Concurrent sessions | Should an account have a maximum number of sessions, and what happens at it? | No maximum for now, documented. People see and end their own sessions | **Approved** (owner, 2026-12-25) |
| **D-097** Key rotation periods | How often are keys, passwords and provider secrets rotated on schedule? | Yearly, and at once after suspected exposure or when a person who could read the key leaves ([cryptography](cryptography.md)) | **Approved** (owner, 2026-12-25) |
| **D-098** Data classification | Are the four levels and their requirements right, and what are the missing retention periods (with D-023)? | The four levels as written ([data protection](data-protection.md)). Retention periods stay open for the lawyer (D-023) | **Approved** (owner, 2026-12-25) |
| **D-099** Limit numbers and mail hosts | Are the per-account limits right for real use (`ACCOUNT_*`), and which SMTP hosts may the admin pages use (`SMTP_ALLOWED_HOSTS`)? | 120 changes a minute; an hour: 20 orders, 10 tickets, 60 messages, **500 uploads** (raised from 200). Check the numbers in the pilot. The mail server is named once the email provider is chosen; until then no SMTP host is allowed in a deployed environment | **Approved** (owner, 2026-12-25) |
| **D-117** Sign-in code strength | Lengthen recovery codes from 40 to at least 112 bits (longer to type), and accept only the current TOTP step (stricter about phone clocks)? | Recovery codes of 112 bits, seven groups of four (**built**); older short codes work until replaced. The TOTP window stays one step either side, so that a phone clock slightly off does not lock people out (ASVS 6.5.5 accepted as not met) | **Approved** (owner, 2026-12-25) |
| **D-118** Password and SMS risk | Check passwords against a full breached set (a data set or a service), and offer something stronger than SMS codes or explain the risk? | Not before launch: keep the bundled list of 10,000 and SMS, look at both again after the pilot (ASVS 6.2.12 and 6.6.1 accepted as not met) | **Approved** (owner, 2026-12-25) |

## Unanswered order reminder (T-ORDER-016): raised while building

| ID | Question | What is built (cautious choice) | Status |
|---|---|---|---|
| **D-120** Reminder while the customer decides | An order with a pending amendment (D-015 ASK_ME) is `PLACED` but the store cannot accept it. Should the store still be reminded? | No reminder, portal alert or staff list entry while the amendment is pending. If the customer approves and the reminder time has passed, the sweeper reminds then. The order stays on the order board | **Approved** (owner, 2026-12-25) |
| **D-121** Store phone for Support and Finance | They may see orders but not merchant records, so the staff list shows them no store phone. Should Support see it, to call the store? | Support sees it, Finance does not: the phone is shown with `merchants.manage` or `support.manage` (Operations admin, Support, Super admin). No permission was added or widened | **Approved** (owner, 2026-12-25) |

## Map improvements (T-MOBILE-012): raised while building

| ID | Question | What is built (cautious choice) | Status |
|---|---|---|---|
| **D-122** Far-away hint | From what distance should the customer app ask whether an address is the right one? | 2 km in a straight line, a hint only: the order is never refused, and nothing is said when the customer has not allowed their location. Reversible (`farAwayMeters` in the customer app). Kept at 2 km for the pilot | **Approved** (owner, 2026-12-26) |

## Orders for a later time (T-ORDER-011): raised while building the server

| ID | Question | What is built (cautious choice) | Status |
|---|---|---|---|
| **D-130** Shortest answer time | D-103 lets an answer time shrink towards the last moment the order can be made. How short may it get before a window is not offered? | At least 10 minutes (`minAnswerMinutes` in `order.scheduled`) | **Approved** (owner, 2026-12-25) |
| **D-131** What "3 days ahead" counts | Calendar days of the store's city, or 72 hours? A window after midnight belongs to which day? | Calendar days: today and the next 3, on the store's clock. A window after midnight belongs to the next day | **Approved** (owner, 2026-12-25) |
| **D-132** Order frequency limit | Does the cash frequency limit (`customer.cash_orders` value and frequency rules) also cover later orders? D-112 separates only the open-order count | Yes: the value and frequency limits apply to later orders too | **Approved** (owner, 2026-12-25) |
| **D-133** "Told late" message | D-110 says the customer is told if the order may be late. When exactly? | Only when the courier search of a later order is escalated (no courier found, or payout not configured). A store that has not started, or a courier who is slow, sends nothing to the customer; staff see it in the later-orders list. To be looked at again after the pilot | **Approved** (owner, 2026-12-25) |
| **D-134** Telling the store | Should the store be notified when a customer cancels an accepted later order? | The store is told with an alert in the merchant portal (built in step 3: every page, until dismissed or opened, per member). The order also leaves the upcoming list and shows as cancelled on the board | **Approved** (owner, 2026-12-25) |

## Orders for a later time (T-ORDER-011): raised while building the consoles

| ID | Question | What is built (cautious choice) | Status |
|---|---|---|---|
| **D-140** Alert when support cancels | D-134 alerts the store when the **customer** cancels an accepted later order. Should it also when support (staff) cancels one? | Yes: the same portal alert, saying that support cancelled, also when the store has already started. Orders for now are not included | **Approved** (owner, 2026-12-26) |

## Orders for a later time (T-ORDER-011): raised while building the apps

| ID | Question | What is built (cautious choice) | Status |
|---|---|---|---|
| **D-150** Handover before the window | May a courier hand a later order to the customer before the chosen hour starts? | Nothing blocks it, on the server or in the app. The courier app shows the window and advises not to arrive hours early. Kept so for the pilot, and watch how early deliveries arrive | **Approved** (owner, 2026-12-26) |
| **D-151** Closed stores in the store list | A closed store that takes later orders looks closed in the list and on the home page. Should it be marked "order for later"? | Marked only on the store's own page and at checkout. A list mark needs the list to carry it (server). To be added after the pilot, if customers miss it | **Approved** (owner, 2026-12-26) |

## Push in the mobile apps (T-MOBILE-013): raised while building

| ID | Question | What is built (cautious choice) | Status |
|---|---|---|---|
| **D-160** Sign-out without a network | Signed out while offline, the server session and device token stay until the phone is online and the app opened; until then the phone can still show that person's notifications. Is that acceptable? | Accepted for now: sign-out is never blocked, the app finishes the removal later. Recommendation: keep it for the pilot. Lock-screen texts carry no names or addresses | **Approved** (owner, 2026-12-26) |
| **D-161** Courier who refused notifications | The courier app asks when going online, as before. A courier who refused gets no offer push with the app closed. Should the app remind them? | No new prompt; the existing hint stays. Recommendation: in the pilot, turn notifications on when setting up each courier's phone | **Approved** (owner, 2026-12-26) |
| **D-162** iPhone push | Push works on Android only; the Firebase project has no iOS app. Add iOS with the iPhone build? | Android only. Recommendation: decide with the iOS build (needs an Apple developer account and a Mac) | Open |

## Our own map, routes and live map (T-MAPS-003 to 006): raised while building

| ID | Question | What is built (cautious choice) | Status |
|---|---|---|---|
| **D-163** Who changes a branch's coverage | The merchant portal now shows where a branch delivers. May a store also change it? | Read-only for stores; Operations edits it, because coverage decides fees and who can order. Stores may not change it | **Approved** (owner, 2026-12-26) |
| **D-164** Road distance for money | When are road routes good enough for delivery fees or courier pay? | Never used for money: every road distance is `UNVERIFIED`. Recommendation: do the check in [maps.md](maps.md) section 9 first, then decide the allowed difference | **Approved** (owner, 2026-12-26): the check first, then the owner sets the limit. Until then no road distance is used for money |
| **D-165** Estimated time shown to customers | With routing on, the customer sees an estimated time by road without traffic, called an estimate. Is that wanted from the first day? | Shown as soon as routing and travel time are switched on, always called an estimate | **Approved** (owner, 2026-12-26): customers see it from day one |
| **D-166** Which map design | Which of the four designs do customers see? | Streets is the default; another can be chosen in the Maps page at any time without a release | **Approved** (owner, 2026-12-26): Streets |
| **D-167** Countries beyond Yemen and the GCC | D-004 names Yemen and six GCC countries. May any other country be added? | Yes, from the console. Nothing else changes: a new country starts inactive, and only a super admin activates it, after the readiness checks (D-004) | **Approved** (owner, 2026-12-27) |

## Monitoring (T-OPS-002): raised while building

| ID | Question | What is built (cautious choice) | Status |
|---|---|---|---|
| **D-170** A check from outside the server | Monitoring runs on the server it watches, so it says nothing when that server stops. What notices then? | Nothing yet. Recommendation: an AWS CloudWatch alarm on `StatusCheckFailed` with an email, since the server is already on AWS; before the pilot also an uptime check that opens the API's address | Open |
| **D-171** Who among the staff sees business figures | Sales, best stores and couriers by name are useful to run the business, but support does not need them for its work. | Operations, Finance and the super admin; not Support. Courier ratings only for those who may read reviews. | **Approved** (owner, 2026-12-27): keep it that way |
| **D-172** The courier's name, call and messages for the customer | A customer whose order is on its way wants to know who brings it and to reach them. The number shown for a call is the courier's own: a masked number needs a paid provider. | First name and vehicle, a call and messages, only between the customer and the courier who has the order now, from the assignment until the delivery ends. Support may read the messages for a complaint, and both apps say so; each reading is audited. Text is erased after 90 days. Name, call and messages can each be switched off per market (`delivery.contact`). | **Approved** (owner, 2026-12-28): the name, with call and chat. The limits in the third column (who, how long, 90 days, support reading) are initial values chosen with it; the owner may change them |
| **D-174** Card payment on staging | The rule of ADR-0036 §12a was: no card payment outside automated tests until a failed delivery can be refunded by itself. The owner asked for the Stripe test flow in the customer app (2026-12-28). May staging open it first? | Yes, on staging only: Stripe takes test keys there, so no real money can move. Production stays refused by the policy. Not decided with this: the payment window (D-029), who bears refunds and fees (D-032), disputes (D-034), the account and settlement model (D-018a) | **Built** at the owner's request (2026-12-28); to be confirmed with the release to staging |
| **D-175** Promised arrival time | Should customers see when an order arrives, as a moment or a range, and what happens when it is late? | A range, for example 35–45 min, and no compensation when an order is late. Shown on store cards, at checkout and on the order; counted from the store's acceptance; the order keeps what its customer was shown. Not for orders for a later time, which have a window | **Approved** (owner, 2027-01-01). The starting numbers of the policy `order.arrival` (4 min a km of straight line, 8 min handover, 10 min wide) are an engineering estimate, to be set from real deliveries. Staff see late orders in the admin console and couriers see when an order is due (T-ORDER-019) |

## Phase 8 accounting choices (D-173, 2026-12-30)

The owner approved these choices so that the open Phase 8 tasks can be built. They were proposed by an AI assistant. **This is not an accountant's approval:** every rule built from them is a development rule, is refused in production until a licensed accountant confirms it (T-REQ-005), and uses policies that stay off by default. The one exception is the re-verification after a bank return (D-052), which only holds a payment back and is on by default. D-052, D-055, D-056, D-057 and D-060 above were approved at the same time and on the same terms.

| ID | Question | Decision | Task |
|---|---|---|---|
| **D-173a** Cash on its way to the bank | In the bank at once, or on its way? | A cash in transit account, until the bank confirms the deposit | T-SETTLEMENT-008 |
| **D-173b** Office count short | Loss, employee debt, or review? | Held in suspense until two people review it; then a loss, or a debt if fault is proven | T-SETTLEMENT-008 |
| **D-173c** Office count over | Income, or held? | Held as a liability until its owner is found. Never income by itself; old unclaimed money waits for legal advice | T-SETTLEMENT-008 |
| **D-173d** Courier repays a reviewed debt | Income, or less debt? | It reduces `courier_receivable` | T-SETTLEMENT-008 |
| **D-173e** Missing cash brought before the review | Wait, or reduce the shortage? | It reduces the shortage held in suspense at once | T-SETTLEMENT-008 |
| **D-173f** Extra cash from a courier | Income, or held? | Held as a liability, then returned or assigned to its owner. A confirmed tip stays with the courier (D-074g) | T-SETTLEMENT-008 |
| **D-173g** Money moved to the company books | Any amount, or a limit? | Only the platform's own earned money, never the stores', couriers' or customers' money; two people approve (D-074h) | T-SETTLEMENT-008 |
| **D-173h** General bank charges | With processing fees, or apart? | A separate expense account | T-SETTLEMENT-008 |
| **D-173i** Commission when the store is at fault | Kept, or given back? | The commission on the refunded item is given back; the store bears the rest | T-PAYMENT-009 |
| **D-173j** Platform or its courier at fault | Which expense? | A new expense account for customer refunds, not a discount | T-PAYMENT-009 |
| **D-173k** Store already paid | Ask for cash, or deduct? | Deducted from its next payout. Needs a clause in the store contract | T-PAYMENT-009 |
| **D-173l** Maximum refund | A fixed amount, or the price paid? | What the customer paid for the item, and a separate limit for goodwill. **The goodwill limit is not set: goodwill stays off until the owner gives an amount** | T-PAYMENT-009 |
