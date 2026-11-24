# Technical & Business Review of the Approved Plan

- **Reviewed document:** `delivery_platform_final_technical_plan.md` v2.0 (23 Oct 2026), all 28 sections.
- **Review date:** 2026-11-24
- **Status of the original plan:** unchanged. This review does not modify it; approved changes are recorded in [`open-decisions.md`](open-decisions.md) and ADRs under [`adr/`](adr/).

Severity scale: **Critical** (blocks safe implementation or risks money/data loss), **High** (would produce wrong behaviour in a core flow), **Medium** (gap that will cause rework or operational pain), **Low** (clarity / hygiene).

"Approval" = whether the product owner must decide before the recommendation becomes a rule. Every "Yes" item has a matching `D-xxx` entry in `open-decisions.md`.

## Summary

| Group | Count | Critical | High | Medium | Low |
|---|---|---|---|---|---|
| A. Confirmed problems (contradictions, errors, missing rules) | 24 | 3 | 14 | 6 | 1 |
| B. Potential risks | 12 | 1 | 3 | 7 | 1 |
| C. Optional enhancements | 6 | – | – | 2 | 4 |

The five findings that most affect the next weeks of work:

1. **TR-A01** – The phase order is inconsistent with the plan's own sequence diagram: Outbox/BullMQ (Phase 7) are needed by Phases 4–6. *Recommend moving the minimal Outbox + worker foundation into Phase 1.*
2. **TR-A02** – Identity architecture is unresolved and self-contradictory (§20.1 prefers external OIDC; §11.3 lists custom `/auth/login`). This blocks Phase 2 and every UI.
3. **TR-A05/A06/A07** – The order state machine cannot represent cash orders, merchant-acceptance timeouts, or the delivery leg.
4. **TR-A12** – Money representation for YER is undefined, and Yemen currently runs two de-facto rial regimes (see TR-B01).
5. **TR-A14/A15** – Commission, delivery fee, and cash-custody rules are undefined; settlements cannot be built correctly without them.

---

## A. Confirmed problems

### TR-A01 — Phase ordering contradicts the plan's own flows
- **Section:** §24 (Phases 4–7), §10.6, §13.2, §8.7
- **Severity:** High · **Approval:** Yes (D-001)
- **Problem:** The order-creation sequence (§10.6) writes an Outbox record in the same transaction as the order (Phase 4). Phase 5 requires "notify merchant dashboard of changes"; Phase 6 requires offers with expiry (a delayed job). But the Outbox, Redis and BullMQ are scheduled for Phase 7.
- **Why it matters:** Either Phases 4–6 are built without reliable events and retrofitted later (rework in every use case), or they cannot meet their own Definition of Done.
- **Scenario:** In Phase 6 an offer is created with a 60 s TTL. Without a queue/scheduler nobody expires it; the delivery stays `OFFERING` forever.
- **Recommendation:** Move the *infrastructure* part of Phase 7 into Phase 1: `outbox_messages` table, outbox relay in the worker process, BullMQ connection, one generic job processor, retry/backoff conventions, DLQ visibility. Phase 7 keeps notification *channels* (email/SMS/push providers, templates, preferences).
- **Alternatives:** (a) Keep the order and stub events with synchronous calls — creates exactly the dual-write problem §13.2 warns about. (b) Use PostgreSQL `LISTEN/NOTIFY` only — loses retries/delays.
- **Impact:** No stack change, no extra cost (Redis already in the stack). Phase 1 grows by ~2 days; Phase 7 shrinks.

### TR-A02 — Identity provider undecided and contradictory
- **Section:** §8.1, §11.3 (Identity), §18.4, §20.1, §24 Phase 0/2, §26
- **Severity:** Critical (blocking) · **Approval:** Yes (D-002)
- **Problem:** §20.1 prefers an external OIDC provider with Authorization Code + PKCE (Keycloak mentioned); §11.3 lists first-party `/auth/login`, `/auth/refresh`; §11.3 itself warns not to build UIs before the identity decision. Registration is missing entirely (no `/auth/register`, OTP, password reset). Phone-number identity (the norm for Yemeni consumers) depends on SMS, whose deliverability to Yemen is uncertain (TR-B03).
- **Why it matters:** Auth shapes token format, session revocation, web BFF cookies, Socket.IO handshake, mobile storage, and every guard. Choosing late forces rework across all apps.
- **Scenario:** Mobile apps are built against custom JWT login; later Keycloak is adopted → login screens, refresh logic, and guards are rewritten.
- **Options:**
  | Option | Pros | Cons |
  |---|---|---|
  | **A. In-app auth in NestJS with vetted libraries** (Argon2id passwords, short-lived access JWT via `jose`, opaque rotating refresh tokens stored hashed in `user_sessions`, reuse detection) | One deployable, no extra infra; immediate revocation is easy (session table); full control over phone/OTP flows; fits plan §24 Phase 2 "build using trusted libraries after a documented decision" | We own security-sensitive code (must follow OWASP ASVS; extra testing) |
  | B. Self-hosted Keycloak (OIDC + PKCE) | Mature standard protocols, admin UI, MFA | Extra JVM service to operate, patch, back up; phone/OTP login needs custom SPIs; heavier for a small team (§26.1 warns against this) |
  | C. Managed IdP (Auth0, Cognito, Firebase Auth) | Less ops | Recurring cost; availability, data residency and SMS-OTP delivery to Yemen unverified; sanctions/compliance exposure |
- **Recommendation:** **Option A**, designed so it can be fronted by OIDC later (standard JWT claims `iss`, `aud`, `sub`, `sid`; per-request session validity check). Customers/couriers: phone + password, phone verified via OTP when an SMS provider is approved (until then, admin-verified or verification-deferred — see D-002b). Merchant/admin web: same API via the TanStack Start BFF with HttpOnly cookies.
- **Impact:** Unblocks Phase 2 immediately; no paid service; adds `user_sessions`, `otp_challenges` tables.

### TR-A03 — Suspension does not revoke active access
- **Section:** §8.1, §12.4, §20.1, scenario list
- **Severity:** High · **Approval:** No (follows from D-002)
- **Problem:** With stateless JWTs a suspended user keeps working until token expiry; open Socket.IO connections stay in rooms indefinitely.
- **Scenario:** A courier is suspended for fraud at 10:00 but keeps accepting offers with a 1-hour access token.
- **Recommendation:** Access tokens ≤ 10 min **and** each request checks session status (`user_sessions.revoked_at`, `users.status`) through a cached lookup (≤ 30 s staleness, invalidated on suspension). On suspension/revocation: revoke sessions in DB and emit an event that disconnects that user's sockets.
- **Impact:** One indexed lookup per request (cacheable in Redis).

### TR-A04 — Missing endpoints for in-scope features
- **Section:** §11.3 (vs §2.1, §5.1, §19)
- **Severity:** Medium · **Approval:** No (they implement already-approved features)
- **Missing:** registration, OTP verify/resend, password reset; `/me/addresses` CRUD; merchant store profile, hours, temporary closure/busy mode, service-area assignment; merchant categories/option groups; merchant members management; courier **offer reject**, **en-route** (`EN_ROUTE` exists in §10.2 but has no endpoint), **cash collected** confirmation, current active delivery; customer delivery tracking read endpoint; notifications list/mark-read + device token registration; reviews; support tickets; all `/admin/*` CRUD (merchants, stores, couriers, customers, service areas, fees, commission rules, manual dispatch, order intervention, refunds approval, cash reconciliation, audit log search); file upload (presigned URL) endpoints; Socket.IO ticket endpoint for browsers (TR-A20).
- **Recommendation:** The full list is maintained in [`api-contracts.md`](api-contracts.md), marked *planned* vs *implemented*.

### TR-A05 — Order state machine assumes every order starts in `PENDING_PAYMENT`
- **Section:** §10.1, §10.4
- **Severity:** High · **Approval:** Yes (D-005)
- **Problem:** Cash orders have nothing to pay up front, yet the only entry state is `PENDING_PAYMENT`. §10.1 also leaves open whether `PAYMENT_FAILED` belongs to Order or Payment.
- **Recommendation:** Initial state depends on payment method: `CASH → PENDING_STORE`; `ONLINE → PENDING_PAYMENT → PENDING_STORE`. Payment failure lives in the Payment aggregate; the order goes to `CANCELLED` with reason `PAYMENT_FAILED` / `PAYMENT_EXPIRED` (no `PAYMENT_FAILED` order state).

### TR-A06 — No expiry/timeout path for orders the store never handles
- **Section:** §10.1, §13.1 (reminders mentioned, outcome not)
- **Severity:** High · **Approval:** Yes (D-006)
- **Scenario:** A store's tablet is off; the order sits in `PENDING_STORE` while the customer waits indefinitely; for online orders money is held.
- **Recommendation:** Add terminal state `EXPIRED`. Configurable acceptance window per store/city (proposed default: reminder at 3 min, auto-expire at 8 min — **values need approval**). Expiry releases reservations and triggers refund/void for paid orders.

### TR-A07 — Order lifecycle skips the delivery leg; order/delivery coupling undefined
- **Section:** §10.1, §10.2
- **Severity:** High · **Approval:** Yes (D-005)
- **Problem:** Order goes `READY_FOR_PICKUP → COMPLETED`, so customers can't see "on the way", and it is undefined which delivery event completes the order, or what happens to the order when delivery fails after pickup.
- **Recommendation:** Order states: `PENDING_PAYMENT, PENDING_STORE, ACCEPTED, PREPARING, READY_FOR_PICKUP, PICKED_UP, DELIVERED, COMPLETED*, CANCELLED, REJECTED, EXPIRED, DELIVERY_FAILED`. Order transitions `PICKED_UP`/`DELIVERED`/`DELIVERY_FAILED` are driven only by Delivery events in the same transaction. (*`COMPLETED` optional: could equal `DELIVERED` + cash reconciled; recommend dropping it and using `DELIVERED` as terminal-success to avoid two near-identical states.*) Delivery may also be assigned *before* `READY_FOR_PICKUP` (courier travels while food is prepared) — see TR-A09.

### TR-A08 — No cancellation matrix (actor × state × financial/inventory effect)
- **Section:** §10.1, §8.6, §26 ("cancellation and refund rules — Phase 0")
- **Severity:** High · **Approval:** Yes (D-007)
- **Problem:** Plan requires the policy in Phase 0 but defines none. Needed per state: who may cancel (customer/merchant/admin/system), fee, refund amount, inventory effect (release vs write-off), courier compensation.
- **Recommendation (proposal):** Customer may cancel free in `PENDING_PAYMENT`/`PENDING_STORE`; after `ACCEPTED` only via support/admin; merchant "cancel" after acceptance = admin-mediated with reason; after `PICKED_UP` only admin, and goods are not returned to stock automatically. Full matrix in [`order-lifecycle.md`](order-lifecycle.md) marked *proposed*.

### TR-A09 — Dispatch timing and offer strategy undefined
- **Section:** §8.7, §10.2, §11.3
- **Severity:** High · **Approval:** Yes (D-008)
- **Problem:** Unclear when dispatch starts (at `ACCEPTED`? at `READY`?), whether offers go to one courier at a time or broadcast to many, offer TTL, max attempts, and what happens when no courier accepts.
- **Scenarios covered:** simultaneous accepts, accepting an expired offer, no courier available, courier arriving before food is ready.
- **Recommendation:** Start dispatch at `ACCEPTED` (configurable lead time per store based on prep estimate). Sequential offers (one courier, TTL 45–60 s) ranked by distance/idle time; after N failures or T minutes → escalate to admin dispatch queue (manual assignment). Atomicity: `UPDATE deliveries SET courier_id=$1, status='ASSIGNED' WHERE id=$2 AND courier_id IS NULL AND status='OFFERING'` + offer `UPDATE … WHERE status='PENDING' AND expires_at > now()` in one transaction; partial unique index "one active delivery per order"; optionally "one active delivery per courier" (D-008c). Broadcast mode can be added later with the same atomic guard.

### TR-A10 — Delivery failure after pickup has no defined outcome
- **Section:** §8.7, §10.2
- **Severity:** High · **Approval:** Yes (D-009)
- **Problem:** Customer unreachable / refuses / wrong address after pickup: who owns the goods, is the courier paid, is the customer charged (cash order means nothing was collected), how many contact attempts and how long to wait.
- **Recommendation:** Courier must log ≥ 2 contact attempts and a wait timer (e.g. 10 min) before `FAILED` is allowed; admin reviews; goods returned to store or disposed per store policy; courier fee still owed (platform-borne); customer flagged; repeated no-shows block cash ordering (see TR-B07).

### TR-A11 — Delivery address is not snapshotted on the order
- **Section:** §9.3 (snapshots items only), scenario "customer edits/deletes address"
- **Severity:** High · **Approval:** No
- **Recommendation:** Copy address text, coordinates, contact phone, and delivery notes into the order at creation. `addresses` rows become soft-deletable; orders never reference mutable address data for fulfilment.

### TR-A12 — Currency representation and rounding undefined
- **Section:** §9.3, §14.2, §26
- **Severity:** Critical (before Phase 4) · **Approval:** Yes (D-003)
- **Problem:** The plan requires a decision but makes none. ISO 4217 gives YER an exponent of 2, but fils are not used in practice; prices are quoted in whole rials.
- **Recommendation:** Store all money as `BIGINT` **minor units** with an explicit `currency` (`CHAR(3)`) on every monetary row; currency metadata table holds the exponent (YER = 2 per ISO). Pricing rounds customer-facing totals to whole rials using a documented rule (round-half-up at line level? — **decision**); commission splits use largest-remainder allocation so parts always sum to the total. One currency per order; one currency per city (data, not code). API serialises money as `{ amountMinor: "150000", currency: "YER" }` (string to avoid JS/Dart integer limits).
- **Alternative:** `NUMERIC(18,2)` in DB — fine in PostgreSQL but Prisma returns `Decimal` objects; integer minor units are simpler to test and reconcile.

### TR-A13 — Inventory reservation lifecycle incomplete
- **Section:** §8.4, §14.3, §26 ("inventory policy before checkout")
- **Severity:** High · **Approval:** Yes (D-010)
- **Problem:** When is a reservation converted to a deduction (at acceptance? pickup?), when does it expire (online payment pending), what happens on cancellation after preparation started (food already made), and what "simple availability" means for stores without counts.
- **Recommendation:** Per-store `inventory_mode`: `TRACKED` (on_hand/reserved with conditional updates) or `AVAILABILITY_ONLY` (in-stock flag; no reservations). Reserve at order creation; reservation TTL = payment window for online orders; convert to sale at `PICKED_UP`; release on reject/expire/cancel before `PREPARING`; after `PREPARING` the merchant chooses "return to stock" or "write off" (movement reason recorded). DB `CHECK (reserved >= 0 AND reserved <= on_hand)` plus atomic `UPDATE … WHERE on_hand - reserved >= :qty`.

### TR-A14 — Commission, fee and discount allocation rules undefined
- **Section:** §14.1, §14.4, §26
- **Severity:** Critical (before Phase 8; affects Phase 4 snapshot fields) · **Approval:** Yes (D-011)
- **Problem:** Commission base (subtotal before or after merchant discount? includes options?), who funds discounts (platform vs merchant), who receives the delivery fee (platform vs store courier vs platform courier), courier pay model (per delivery, distance-based, salaried), minimum-order and small-order fees, taxes.
- **Why now:** The order snapshot (Phase 4) must store the inputs needed to compute settlements later, or historical orders cannot be settled.
- **Recommendation:** Snapshot on every order: `commission_rule_id`, `commission_bps`, `discount_funding` per discount line, `delivery_fee_owner`, `courier_payout_amount` (computed at assignment). Model commission rules as versioned data (no hard-coded percentages).

### TR-A15 — Cash custody model undefined
- **Section:** §10.4, §15.3, §26 ("cash policy")
- **Severity:** High · **Approval:** Yes (D-012)
- **Problem:** For platform couriers on cash orders: does the courier pay the merchant at pickup (courier pre-funds), or does the platform settle the merchant later while the courier remits cash to the platform? For store couriers the merchant collects — then the merchant owes the platform commission. Each model produces different ledger entries, courier float limits and risk.
- **Recommendation:** MVP: courier collects from customer and **remits to the platform** (cash-in-hand tracked per courier with a configurable cap that blocks new cash offers); platform settles merchants periodically. Store-courier orders: merchant collects; commission becomes a receivable from merchant netted in settlement. Overpayment/shortage recorded as `cash_collections.discrepancy` with mandatory reason + admin approval.

### TR-A16 — Ledger model left optional
- **Section:** §9.1 (`ledger_accounts` "if needed"), §14.4
- **Severity:** High · **Approval:** Yes (D-013)
- **Problem:** A single-entry list of amounts cannot prove that platform, merchant, courier and customer balances reconcile.
- **Recommendation:** Minimal **double-entry** ledger from the start: `ledger_accounts` (per party + system accounts like `cash_in_transit`, `platform_revenue`, `merchant_payable`), `ledger_transactions` (one per business event, idempotency key = source event id), `ledger_entries` (debit/credit, amount_minor > 0, currency). Invariant: per transaction Σdebits = Σcredits (enforced by a deferred constraint trigger). Corrections via reversing transactions only (DB trigger blocks UPDATE/DELETE).

### TR-A17 — Store-courier model undefined
- **Section:** §2.3, §5.1, §8.7, §26
- **Severity:** High · **Approval:** Yes (D-014)
- **Questions:** Can a store courier also take platform deliveries? Belong to several stores? Who verifies them? Does the store's own courier see platform offers?
- **Recommendation (MVP):** A courier is either `PLATFORM` or `STORE` (membership to exactly one merchant). Stores choose delivery mode: `PLATFORM_ONLY`, `STORE_ONLY`, `STORE_FIRST_THEN_PLATFORM`. Store couriers receive offers only for their merchant's orders.

### TR-A18 — Grocery partial availability / substitutions not specified
- **Section:** §2.1 (grocery in scope), scenario list
- **Severity:** High · **Approval:** Yes (D-015)
- **Recommendation (MVP-minimal):** Before acceptance the merchant may mark lines unavailable → order total recalculated server-side → if total decreases: cash order auto-adjusts; online order produces partial refund; if the customer opted "cancel if anything missing", order is rejected instead. No free-form substitutions in MVP. Weighed items (kg) excluded from MVP (fixed packs only) — see TR-A19.

### TR-A19 — Variable-weight products and units of measure
- **Section:** §8.3, scenario "different units"
- **Severity:** Medium · **Approval:** Yes (D-015)
- **Problem:** Price unknown until weighed → final total changes after order; complicates cash collection and online capture.
- **Recommendation:** MVP sells fixed-quantity SKUs only (`unit` is descriptive). Weighted items deferred.

### TR-A20 — Web BFF cookies vs Socket.IO authentication
- **Section:** §12.3, §18.4
- **Severity:** Medium · **Approval:** No
- **Problem:** If access tokens stay inside the TanStack Start server (HttpOnly cookie session), the browser has nothing to present to the NestJS Socket.IO gateway.
- **Recommendation:** BFF endpoint obtains a **single-use socket ticket** (TTL 30 s) from the API; browser connects with `auth: { ticket }`. Mobile apps pass the access token in the handshake `auth` payload (never the query string). Gateway re-validates the session periodically and on `session.revoked` events.

### TR-A21 — Idempotency semantics incomplete
- **Section:** §9.3, §11.1, §21.2 #1
- **Severity:** Medium · **Approval:** No
- **Recommendation:** Scope = (user_id, method + route, key). Store request hash; same key + different body → `422 IDEMPOTENCY_KEY_REUSED`; same key while first request in flight → `409 IDEMPOTENCY_IN_PROGRESS`; completed → replay stored status + body. Retention 24–72 h. Required on order creation, cancel, payment intent, refund, courier state transitions, cash collection.

### TR-A22 — Quote / price-change consent policy ambiguous
- **Section:** §8.5, §14.2
- **Severity:** Medium · **Approval:** Yes (D-016)
- **Problem:** "Re-verify or recompute" does not say whether the customer is charged a new total silently.
- **Recommendation:** `POST /orders` carries `quoteId`; if any component changed or quote expired → `409 QUOTE_CHANGED` with a fresh quote; the customer must confirm again. Never silently charge a different total.

### TR-A23 — Admin role set is too coarse; no finance role / separation of duties
- **Section:** §5.1, §20.2
- **Severity:** Medium · **Approval:** Yes (D-017)
- **Recommendation:** Roles: `CUSTOMER`, `COURIER`, merchant-scoped `MERCHANT_OWNER`/`MERCHANT_MANAGER`/`MERCHANT_STAFF`, platform `SUPER_ADMIN`, `OPS_ADMIN` (dispatch, merchants, couriers), `FINANCE` (refund approval, settlements, cash reconciliation), `SUPPORT` (read + notes + limited cancels). Permissions are code-defined constants mapped to roles in DB; four-eyes approval for settlements and manual ledger corrections (optional in MVP — D-017b).

### TR-A24 — Turbo appears in the repo tree but not in the approved stack table
- **Section:** §3 vs §7
- **Severity:** Low · **Approval:** No (recorded as ADR-0003)
- **Recommendation:** Start with plain `pnpm -r`/`--filter` scripts; add Turborepo when build times justify it. No functional impact.

---

## B. Potential risks

### TR-B01 — Split Yemeni rial regime
- **Section:** §2.3, §9.3, §26 · **Severity:** Critical · **Approval:** Yes (D-003, D-004)
- **Risk:** Yemen has two circulating rial note series with very different exchange rates (pre-2017 "old" notes in Sana'a-administered areas; newer notes issued by CBY-Aden). Unofficial trackers in Nov 2026 indicate roughly 533 vs ~1,600 YER/USD [ACAPS](https://yemen.yeti.acaps.org/xr-commodities/), [Sanaa Center](https://sanaacenter.org/publications/analysis/11562). Both use ISO code `YER`.
- **Impact:** If the platform ever spans both regions, "YER" amounts are not comparable; settlement and price configuration must be per city. Even in one city it determines which payment wallets and banks are usable.
- **Recommendation:** Treat currency as city-level configuration; never sum amounts across cities in reports without explicit conversion; confirm the launch city (D-004). These figures are unofficial and must be re-verified.

### TR-B02 — No verified online payment provider with a merchant API
- **Section:** §15.4 · **Severity:** High · **Approval:** Yes (D-018)
- **Risk:** Research found Yemeni mobile wallets (e.g. ONE Cash, Cash Wallet, Shamil Money, Yemen Post wallet) offering merchant QR/phone payments, but **no verified public developer API with signed webhooks**; a published study notes a unified e-commerce gateway is still under development ([CARPO study](https://carpo-bonn.org/media/pages/publikationen/weitere/fostering-opportunities-for-e-commerce-growth-in-yemen/40216d0389-1757931420/e_commerce_in_yemen_no35_en.pdf)). International card gateways are generally unavailable to Yemeni entities.
- **Recommendation:** Launch cash-only (already the plan). Build `PaymentProvider` port + `fake` sandbox adapter. Commercial outreach to wallets for API documentation, webhook signing, refund support, settlement reports (task T-INT-001). A "manual wallet transfer with admin confirmation" interim flow is possible but must be approved explicitly (D-018b).

### TR-B03 — SMS/OTP deliverability to Yemen
- **Section:** §17, §20.1 · **Severity:** High · **Approval:** Yes (D-019)
- **Risk:** Vendor-reported delivery rates to Yemen are ~80–87%, two-way SMS and short codes are generally unavailable ([sent.dm guide](https://sent.dm/en/resources/sms-compliance/yemen-sms-guide), [Bird](https://bird.com/en-ch/products/sms/destinations/yemen)). These are vendor claims, not measurements.
- **Recommendation:** Do not make SMS OTP the only login/recovery path; pilot 2 aggregators across Yemen Mobile, Sabafon, YOU before choosing; consider WhatsApp OTP or local operator SMS gateways; rate-limit OTP sends.

### TR-B04 — Maps coverage
- **Section:** §16.2 · **Severity:** Medium · **Approval:** Yes (D-020)
- **Risk:** Street addressing is informal; geocoding quality unknown. **Recommendation:** Addresses = pin on map + free-text landmark description + phone; distance by straight-line (PostGIS) for fees in MVP; routing provider evaluated in the launch city before purchase.

### TR-B05 — Business timers stored only in Redis
- **Section:** §13.1 · **Severity:** High · **Approval:** No
- **Risk:** Offer/order expiry implemented solely as BullMQ delayed jobs is lost if Redis loses data.
- **Recommendation:** DB is the source of truth (`expires_at` columns); BullMQ delayed jobs are the fast path; a periodic sweeper (every 30 s) expires anything overdue. Redis with AOF persistence and `maxmemory-policy noeviction` (required by BullMQ).

### TR-B06 — Outbox relay concurrency and ordering
- **Section:** §13.2 · **Severity:** Medium · **Approval:** No
- **Recommendation:** Claim batches with `FOR UPDATE SKIP LOCKED`; BullMQ `jobId = outbox id` for dedupe; handlers idempotent (processed-event table per consumer); per-aggregate ordering not guaranteed → handlers re-read current state from DB instead of trusting payload order.

### TR-B07 — Cash-order abuse (fake orders / no-shows)
- **Section:** not covered · **Severity:** Medium · **Approval:** Yes (D-021)
- **Recommendation:** Verified phone before first cash order (or admin verification while SMS is unavailable); per-customer active-order limit; no-show counter that disables cash ordering after N failures.

### TR-B08 — Courier/merchant onboarding & verification
- **Section:** §5.1, §8.2 · **Severity:** Medium · **Approval:** Yes (D-022)
- **Recommendation:** MVP: admin creates merchants/stores and approves couriers (documents uploaded to object storage, reviewed manually). No self-signup for merchants in MVP.

### TR-B09 — Prisma limits for PostGIS, partial indexes, CHECK constraints, triggers
- **Section:** §3, §9.3 · **Severity:** Medium · **Approval:** No
- **Risk:** Prisma has no native geography type; partial unique indexes, CHECK constraints and immutability triggers aren't fully expressible in the schema.
- **Recommendation:** `Unsupported("geography(Point,4326)")` columns + raw SQL (`$queryRaw` with tagged templates) for spatial queries; hand-edited SQL in migrations for checks/partial indexes/triggers, reviewed in PR; integration tests assert the constraints exist and work.

### TR-B10 — Retention and privacy policy absent
- **Section:** §16.3, §20.5, §26 · **Severity:** Medium · **Approval:** Yes (D-023)
- **Proposal:** Location pings: 30 days then delete (keep per-delivery distance summary); customer location hidden after `DELIVERED`; audit logs 2 years; idempotency records 72 h; notification payloads 90 days; financial records ≥ statutory period (needs legal confirmation in Yemen).

### TR-B11 — Backup RPO/RTO undefined
- **Section:** §23.2 · **Severity:** Medium · **Approval:** Yes (D-024)
- **Proposal:** RPO 15 min (WAL archiving / managed PITR), RTO 4 h, daily full backup to off-site object storage, monthly restore drill.

### TR-B12 — Dependency versions newer than the plan anticipated
- **Section:** §3, §3.1 · **Severity:** Low · **Approval:** No (ADR-0002)
- **Findings (verified 2026-11-24 against npm):** TypeScript 7.0 (native compiler) is incompatible with `ts-jest` (`<7`) and `typescript-eslint` (`<6.1`) → pin **TS 6.0.3**. Prisma's npm `latest` tag points to `8.0.0-rc.35` → pin stable **7.10.1**. NestJS **12** is ESM-only; a spike (Nest 12 + Jest 30 + ts-jest ESM + Supertest) passed using Node's `--experimental-vm-modules` → adopt Nest 12 with that flag; fall back to Nest 11.2.x (CJS) if the ESM test path proves unstable.

---

## C. Optional enhancements (not scope changes unless approved)

| ID | Section | Severity | Suggestion | Approval |
|---|---|---|---|---|
| TR-C01 | §11.2 | Medium | Generic enveloped-response OpenAPI schemas so generated clients get correct types (implemented in foundation) | No |
| TR-C02 | §12 | Medium | Server-assigned rooms at connect (`user:*`, `store:*` from memberships) instead of client-requested joins; only `delivery:*` joins need explicit authorization | No |
| TR-C03 | §8.6 | Low | Human-readable order number (e.g. `A7K-2291`) alongside UUID for phone support | No |
| TR-C04 | §8.2 | Low | Store "busy mode" (extend prep time) and temporary pause, timezone `Asia/Aden`, overnight hours | No |
| TR-C05 | §19.2 | Low | Delivery PIN (4 digits shown to customer) as proof of delivery for online-paid orders | Yes (D-025) |
| TR-C06 | §20 | Low | Phone-number masking between courier and customer — not available without a telephony provider; show numbers only during active delivery | No |

---

## Scenario coverage check (prompt §10)

Each critical scenario is mapped to the finding or document section that defines its handling:

| Scenario | Covered by |
|---|---|
| Product unavailable / price changed during checkout | TR-A22, `pricing-and-inventory.md` |
| Duplicate order submission | TR-A21 |
| Store closes during checkout | `business-rules.md` BR-STORE-03 (re-check open status at order creation) |
| Store rejects a paid order | TR-A05, D-007 (auto refund) |
| Customer cancels at various stages | TR-A08 |
| Order expires before acceptance | TR-A06 |
| Address changed after order | TR-A11 |
| Grocery partial availability | TR-A18 |
| Merchant slow to prepare | TR-A09 (prep estimate, escalation), `order-lifecycle.md` |
| Last item purchased concurrently / reservation expiry / manual stock change | TR-A13 |
| Concurrent offer accepts / expired offer / no courier | TR-A09 |
| Courier unavailable after accepting / cancels after pickup | `delivery-lifecycle.md` (reassignment rules, admin-only after pickup) |
| Customer unreachable / failure after pickup | TR-A10 |
| Merchant's own couriers | TR-A17 |
| Courier offline / stale GPS | TR-B05, `delivery-lifecycle.md` (expected-state checks), `realtime-events.md` |
| Duplicate / out-of-order webhooks, timeout after success, success after expiry | `payments-and-settlements.md` §Webhooks & reconciliation |
| Refunds, cash shortage/overpayment, discrepancies, corrections | TR-A15, TR-A16 |
| Cross-tenant / cross-customer access, unauthorized rooms, suspended sessions, admin overreach | TR-A03, TR-A20, TR-A23, `security.md` |
