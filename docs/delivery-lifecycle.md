# Delivery lifecycle: dispatch, assignment, pickup, delivery, failure, reassignment

> **Status: APPROVED on 2026-12-11 (T-REQ-003)** against D-008, D-009, D-012 (exposure rules), D-014, D-020, D-023 (access rules), D-025 and D-010 (reservation commit at pickup), reconciled with the code and `deliveries_guard` as of that date. Implementation: Phase 6 (T-DELIVERY-*). Fixes TR-A09, TR-A10, TR-A17.
>
> **Conditions still open:** **D-027** (pending-amendment timing) touches this domain only indirectly: an amendment blocks acceptance, so no delivery exists while one is pending. Compensation and responsibility policies (D-007, D-009) remain unapproved. The values below marked as defaults are configuration, not approved commercial values.
>
> **Implemented in session 13** for platform couriers: onboarding, availability and location, deliveries at acceptance, dispatch (candidates, sequential offers, expiry, escalation), atomic acceptance with eligibility and exposure re-checks, courier actions with cash collection, failed deliveries with incidents and resolution. Implementation notes, where this document left a detail open:
> - **Radius:** the search widens from 3 km to 5 km only when nobody eligible is found at the smaller radius; the "configured maximum" is unset until approved.
> - **Dispatch time:** no courier-arrival estimate is approved, so searching starts at acceptance.
> - **Cash exposure:** computed under the courier lock (collected cash counts until remittance exists in Phase 8); nothing is blocked until a limit is configured.
> - **Policies (session 15, ADR-0012):** radii (default 3 → 5 → **8 km**), offer expiry, location freshness and escalation are read from `dispatch.*` policies for the delivery's market, city and branch at each search step; the offer's expiry and the delivery's `dispatch_at` are stored when created and never move with later edits.
> - **Preparation-aware start (D-008):** `dispatch_at = acceptance + max(0, preparation − lead time)`, default lead time **10 min** (planning estimate). When the branch marks the order READY earlier, `dispatch_at` moves to now in the same transaction and `delivery.dispatch_due` starts the search at once (job `dispatch-now-<id>`; the sweep is the fallback).
> - **Cash limit (D-012):** for cash deliveries the courier's exposure (cash in hand = collected − handed in, plus cash of active deliveries, plus this one) must stay within `courier.cash_limit` (courier override, else market default). A market without a limit refuses cash quotes; if the limit is removed after an order was taken, its cash delivery is not offered or assigned (`CASH_LIMIT_NOT_CONFIGURED`) and escalates. Couriers over their limit are skipped. Finance records handovers.
> - **Courier pay (session 24, T-DELIVERY-010, ADR-0016):** computed when the offer is made (delivery zone > branch city > market rule) and stored on the offer; acceptance copies it to the assignment and it never changes. Without an applicable rule nobody is offered the delivery: it is escalated with `PAYOUT_NOT_CONFIGURED` and offered once Finance adds a rule; manual assignment is refused until then.
> - **Escalation** is recorded once and the search continues; Operations can assign manually (`/admin/deliveries/:id/assign`, same eligibility checks).
> - **Re-offers:** when nobody fresh is eligible, couriers whose earlier offer for the delivery merely expired are asked again; couriers who declined or released it are not.
> - **Withdrawal:** going offline or being suspended withdraws the courier's pending offer at once (status WITHDRAWN) and the next courier is asked.
> - **Unreachable customer:** the 10-minute wait is measured from the delivery's EN_ROUTE transition on the server clock.
> - **Custody:** after a failure the courier keeps the assignment (and gets no new offers) until support resolves the incident; the cash stays EXPECTED until then.
> - **Merchant couriers (T-DELIVERY-011, ADR-0041):** built; see [Legs and merchant couriers](#legs-and-merchant-couriers).
> - The "one ACCEPTED offer per delivery" index listed below was dropped: after a release, a later courier legitimately accepts a new offer. Exclusivity is guaranteed by the conditional assignment and one ACTIVE assignment per delivery.
> State names (identical in schema, domain, API, SQL, tests): `PENDING, SEARCHING, ASSIGNED, AT_STORE, PICKED_UP, EN_ROUTE, DELIVERED, FAILED, RETURNED, CANCELLED`. The state machine and its coupling to orders, payments and inventory are in [`order-lifecycle.md`](order-lifecycle.md#2-delivery-owner-delivery).

## Configuration (defaults approved; all values configurable)

| Setting | Default |
|---|---|
| Dispatch start | After merchant acceptance, at `dispatch_at = accepted_at + max(0, prep_estimate − lead_time)`, lead time default 10 min (policy `dispatch.timing`; never before acceptance); moves to now when the branch marks the order `READY` earlier |
| Offer strategy | Sequential; **one active offer per delivery** |
| Offer TTL | 45 s |
| Search radius | 3 km → 5 km → 8 km (default maximum; policy `dispatch.*`, ADR-0012) |
| Max location age for automatic selection | 2 min |
| Active deliveries per courier | 1 (MVP) |
| Escalation | After 5 unsuccessful offers **or** 5 min of searching, whichever comes first |
| Recovery sweeper | ~30 s |

Distances here are **straight-line PostGIS estimates** for filtering and ranking, never presented as road distance (D-020).

## Eligibility and ranking

A courier is a candidate only if all hold (re-checked at acceptance, not just when the offer is created):

1. Courier profile `APPROVED`, not suspended, status `AVAILABLE`.
2. Courier organisation matches the store's mode (D-014): platform couriers for `PLATFORM_ONLY` and the platform leg of `STORE_FIRST_THEN_PLATFORM`; the merchant's approved couriers (and, if configured, branch) for `STORE_ONLY` and the store leg.
3. No active delivery (partial unique index on `deliveries(courier_id) WHERE status IN ('ASSIGNED','AT_STORE','PICKED_UP','EN_ROUTE')`).
4. Last location no older than 2 min and within the current radius.
5. **Cash exposure** (D-012): `cash_in_hand + expected cash of the courier's assigned cash deliveries + this delivery's expected cash ≤ limit` (limit configurable per market; no value approved). Evaluated with the courier row locked (`SELECT … FOR UPDATE` on `courier_profiles`) in the acceptance transaction, so concurrent acceptances cannot bypass it.

Ranking among eligible couriers: shortest estimated pickup distance/time, then location freshness, then lower cash exposure, then longest idle time (fairness), then courier id (deterministic).

## Legs and merchant couriers

Each delivery is on a **leg**. `PLATFORM_ONLY` is on the PLATFORM leg, `STORE_ONLY` on the STORE leg, and `STORE_FIRST_THEN_PLATFORM` starts on the STORE leg.

- **Merchant couriers** are nominated by phone by the merchant (OWNER, MANAGER), accept in their own account and are approved by Operations like any courier (D-022). They serve all branches or listed ones. The merchant can end the employment unless they hold a delivery.
- **STORE leg:** only that merchant's approved, online couriers whose scope covers the branch, with the same freshness, radii, ranking, offer TTL and one-delivery rules. No platform pay (so no `PAYOUT_NOT_CONFIGURED`) and no platform cash limit. `STORE_ONLY` escalates as usual and never leaves the leg.
- **Fallback (`STORE_FIRST_THEN_PLATFORM` only):** to the PLATFORM leg at once when the merchant has no approved courier for the branch (`NO_STORE_COURIER`); when no candidate is left and an offer on this leg was declined (`STORE_LEG_DECLINED`); when `dispatch.store_leg` (default 5 offers or 5 minutes) is exceeded (`STORE_LEG_TIMEOUT`); when the merchant is at its debt limit and platform couriers can collect cash (`STORE_DEBT_LIMIT`, D-074, checked before offering); or when staff move it (`STAFF`). One transaction under the delivery lock: leg, clock, offer count and escalation restart; a `delivery_fee_ownership_changes` row, a history row and `delivery.leg_changed` are written. The customer total never changes. The database allows the move once.
- The leg is also checked at acceptance, manual assignment, the picker and custody transfer. Courier pay, waiting-time and failed-delivery additions and courier compensation do not exist on the STORE leg.
- The store leg's time limit counts from the start of the leg: after a release late in the leg the next step falls back.

## Offers and atomic acceptance

```sql
-- one transaction
SELECT … FROM courier_profiles WHERE user_id = :me FOR UPDATE;            -- serialises exposure checks per courier
UPDATE delivery_offers SET status = 'ACCEPTED', responded_at = now()
 WHERE id = :offerId AND delivery_id = :deliveryId AND courier_id = :me
   AND status = 'PENDING' AND expires_at > now();                         -- 0 rows → 409 OFFER_NOT_AVAILABLE
UPDATE deliveries SET status = 'ASSIGNED', courier_id = :me, assignment_id = :newAssignment,
                      version = version + 1
 WHERE id = :deliveryId AND status = 'SEARCHING' AND courier_id IS NULL;  -- 0 rows → rollback, 409 DELIVERY_ALREADY_ASSIGNED
-- + order still READY/ACCEPTED/PREPARING (not terminal) checked in the same tx
-- + courier pay copied from the offer to the assignment (D-011, ADR-0016; never recomputed)
-- partial unique indexes: one PENDING offer per delivery; one ACTIVE assignment per delivery;
--                         one active delivery per courier
-- (a "one ACCEPTED offer per delivery" index was dropped: a later courier may accept a new offer after a release)
```

- The offer must belong to that delivery **and** that courier.
- **Expired offers** fail the `expires_at > now()` check; client clocks do not matter.
- **Offer expiry** runs from a BullMQ delayed job, with the database sweeper as the safety net. Expiry moves the offer to `EXPIRED` and the dispatcher creates the next offer.
- **Escalation** sets `escalated_at`, alerts operations and enables manual assignment. Manual assignment goes through the same transaction and the same eligibility checks (an admin can override only the ranking, never eligibility).

## Transitions, actors and side effects

Edges are enforced by `DELIVERY_EDGES` (`delivery-state.ts`) and the `deliveries_guard` trigger; every change appends `delivery_status_history` in the same transaction; creation, cancellation and dispatch-due also write `delivery.*` outbox events. Courier actions and staff actions lock **the order first, then the delivery**.

| From → To | Actor | Guard | Side effects |
|---|---|---|---|
| (create) `PENDING` | system, in the order's `ACCEPTED` transaction | order `PLACED` and not expired | `dispatch_at` and expected cash snapshotted |
| `PENDING → SEARCHING` | system (job `dispatch-now-<id>`, sweeper), staff (manual) | `dispatch_at <= now()` or order `READY` | first offer created; courier pay snapshotted on the offer |
| `SEARCHING → ASSIGNED` | courier (accept offer), staff (manual assign) | offer `PENDING` and `expires_at > now()`; order not terminal; courier eligible, row locked, no active delivery; cash exposure within limit | assignment `ACTIVE` with pay copied; PIN confirmation created; other offers withdrawn |
| `ASSIGNED → AT_STORE` | assigned courier | current assignment, `expectedStatus` | – |
| `ASSIGNED`/`AT_STORE → SEARCHING` | courier (release), support (unresponsive courier) | before pickup | assignment `RELEASED`, PIN superseded, new offer cycle |
| `AT_STORE → PICKED_UP` | assigned courier | **order `READY`** (`409 ORDER_NOT_READY` otherwise) | reservations `COMMITTED` (movement `SALE`) |
| `PICKED_UP → EN_ROUTE` | assigned courier | – | customer live location enabled; unreachable wait clock starts |
| `EN_ROUTE → DELIVERED` | assigned courier (PIN when required, cash amount recorded) | PIN confirmed; current assignment | cash `COLLECTED`, discrepancy if not exact, custody postings, assignment `COMPLETED`, pay accrued, order `COMPLETED` |
| `PICKED_UP`/`EN_ROUTE → FAILED` | assigned courier, support | cause recorded; D-009 contact attempts and wait for `CUSTOMER_UNREACHABLE` | incident `OPEN`; courier keeps the assignment; cash stays `EXPECTED`; order stays `READY` |
| `FAILED → RETURNED` | support (after store confirms receipt) | incident resolution `RETURNED_TO_STORE` | assignment closed; order `FULFILLMENT_FAILED`; nothing returns to sellable stock automatically |
| `FAILED` (resolved `DISPOSED`/`LOST`) | support | incident `OPEN` | delivery stays `FAILED`; cash `NOT_COLLECTED`; order `FULFILLMENT_FAILED` |
| `FAILED` (resolved `DELIVERED_LATER_BY_SUPPORT`) | support | incident `OPEN`; cash kept by the courier recorded | delivery stays `FAILED`; assignment `COMPLETED`; pay accrued; order `COMPLETED` |
| `PENDING`/`SEARCHING`/`ASSIGNED`/`AT_STORE → CANCELLED` | system, in a staff order cancellation | order cancel; refused from `PICKED_UP` (`409 DELIVERY_ALREADY_PICKED_UP`) | offers `WITHDRAWN`, assignment `CANCELLED`, PIN superseded, courier told |

- **Terminal:** `DELIVERED`, `RETURNED`, `CANCELLED`. After `FAILED` the only delivery edge is `RETURNED`.
- **Races.** Cancel vs pickup: both lock the order first; whichever commits second sees the other's state (`DELIVERY_ALREADY_PICKED_UP` or `ORDER_NOT_READY`). Two acceptances: conditional update on `status='SEARCHING' AND courier_id IS NULL`. Accept vs offer TTL: `expires_at > now()` inside the same update; the expiry job and sweeper only mark the offer `EXPIRED` and create the next one. Stale courier actions after release or reassignment: `409 ASSIGNMENT_NOT_CURRENT`.
- **Late events never reopen an order:** a courier action on a cancelled order returns `409` (`ASSIGNMENT_NOT_CURRENT` or `DELIVERY_STATE_CONFLICT`), and `orders_guard` has no edge out of a terminal order.

## Courier actions

- `POST /courier/deliveries/:id/<action>` with an `Idempotency-Key` header and `expectedStatus` in the body; `409 DELIVERY_STATE_CONFLICT` returns the current state for resync (plan §21.2 #10).
- Every action also checks that the caller holds the **current** assignment (`assignment_id`); a stale action after reassignment gets `409 ASSIGNMENT_NOT_CURRENT`.
- Pickup is allowed only when the order is `READY`. `AT_STORE` before `READY` is fine.
- Location is accepted only from the assigned courier during an active delivery, or from an available courier (plan §16.3). Points implying more than 150 km/h or older than 2 min are stored with a flag and not used for dispatch.
- Location reports have a per-courier Redis limit of 6 per 15 seconds by default (configurable via `COURIER_LOCATION_RATE_LIMIT_PER_15_SECONDS`), with headroom for normal 5-second reporting. Rejected reports do not change stored positions; Redis outages follow the general rate limiter's fail-open policy.

## Delivery confirmation PIN (D-025)

> **Implemented in session 25 (T-DELIVERY-009, [ADR-0018](adr/0018-delivery-pin.md)).** One detail differs from the first wording below. Assignment creates the confirmation, but the code is generated when the customer asks for it: it is returned once and stored only as an HMAC. "Re-send" issues a new code, which replaces the old one, and wrong attempts still count. Wrong codes are counted in their own committed transaction. The handover is confirmed in the `delivered` transaction, together with the cash. Whether a PIN is required is decided when the delivery is created: online-paid always; cash at or above the market's `delivery.pin_cash_threshold`, which has no value by default, so it is off.

> **Session 28 (T-DELIVERY-013):** 6-digit codes, 30-minute validity, a per-assignment re-issue limit, and per-market risk rules (every cash order, new customers, prior customer-caused failed deliveries) next to the cash threshold. See the ADR-0018 amendment.

- A per-delivery code, stored only as a hash in `delivery_confirmations` with expiry, attempt counter (configurable limit) and single use, bound to the delivery, the current assignment and the customer.
- The customer sees it in their app (and can ask for a new one). **It is never returned to the courier API.**
- Required for online-paid deliveries and for cash deliveries matching a configurable higher-risk rule.
- **The PIN confirms handover only.** Cash collection is a separate recorded operation with its own amount (payments doc). A correct PIN never marks cash as collected.
- Fallback: support can confirm handover after verifying the customer through an audited support action. There is no courier-side bypass.

## Reassignment

| When | Rule |
|---|---|
| Before pickup (`ASSIGNED`, `AT_STORE`) | The courier can release; support can release an unresponsive courier after connectivity checks (missed heartbeats plus failed contact). Delivery returns to `SEARCHING`, the assignment is closed with a reason, a new offer cycle starts. |
| After pickup (`PICKED_UP`, `EN_ROUTE`) | Only authorised staff. A **custody transfer** is recorded (from courier, to courier, time, reason, evidence). Missed heartbeats alone never transfer goods in someone's possession. |

**Implemented (session 44a, T-DELIVERY-007):**

- `POST /admin/deliveries/:id/reassign` (`deliveries.manage`), from `PICKED_UP` or `EN_ROUTE` only. Staff record it after the couriers handed the goods over; the delivery keeps its status. Locks: order, delivery, new courier. `expectedAssignmentId` makes the second of two simultaneous reassignments fail.
- The new courier passes the same checks as a manual assignment (online, same market, holding nothing, cash limit, a pay rule). Their pay is the rule in force now; the first assignment keeps its snapshot but accrues nothing automatically.
- No cash is collected before the handover to the customer, so only the amount still to collect moves with the delivery. Cash the first courier holds from other orders stays theirs.
- A delivery PIN is replaced: the customer asks for a new code. The unreachable-customer wait restarts at the transfer.

## Failed delivery after pickup (D-009)

- **Unreachable customer:** at least 2 documented contact attempts and a 10-minute wait (configurable), with escalation to support before final failure. No forced waiting or contact attempts in an emergency (`SAFETY_INCIDENT`).
- **Causes:** `CUSTOMER_UNREACHABLE`, `INCORRECT_ADDRESS`, `CUSTOMER_REFUSED`, `COURIER_PROBLEM`, `MERCHANT_ERROR`, `GOODS_DAMAGED_OR_MISSING`, `PLATFORM_FAILURE`, `SAFETY_INCIDENT`.
- The delivery moves to `FAILED` and a `delivery_incidents` row records cause, evidence, custody of goods and cash, and (at resolution) the responsible party and outcome. `RETURNED` only after the store confirms receipt. Returned or prepared goods never go back to sellable stock automatically.
- Financial responsibility and courier/merchant compensation follow reviewed, reason-based policies (configuration; none approved yet). The platform is not made responsible automatically.

- **Delivered later (`DELIVERED_LATER_BY_SUPPORT`, session 44a):** the courier holding the goods handed them over after all. Support records the cash that courier kept; the assignment completes, pay is accrued, the order becomes `COMPLETED` and a required PIN counts as confirmed by support. The delivery stays `FAILED` (no new state edge), and the incident does not count as a customer-caused failure or earn failed-delivery pay.

## Access to customer data (D-023)

- Before assignment: store location, approximate drop-off area, estimated fee/payout and straight-line distance only.
- During the current assignment: customer first name, phone, address snapshot and delivery instructions.
- Access ends **immediately** when the assignment ends or is transferred. Later access is permission-gated and audited.
- Live courier location is shown to the customer only during an active authorised delivery, and only after pickup (T-MOBILE-004): `EN_ROUTE`, or from `PICKED_UP` if policy `delivery.tracking` says so. Never before pickup, never after `DELIVERED`, `FAILED` or a cancellation. The fix must be the current courier's, accepted (unflagged), taken after both the pickup and their assignment (so it cannot show another customer's door), and younger than `maxAgeSeconds`; a courier holding another delivery shows nothing. Where no position exists (no report, or a courier without the app), the customer is told it is not available.
- **Contact (T-DELIVERY-015, D-172):** from the assignment until the delivery ends, the customer may see the courier's first name and vehicle, call them and exchange messages. A conversation belongs to one assignment: after a release or a custody transfer the next courier starts with an empty one, and the one before can neither read nor write.

## Scenario handling

| Scenario | Handling |
|---|---|
| Two couriers accept the same delivery | Conditional updates and partial unique indexes give exactly one winner; the other gets `409` |
| One courier accepts two deliveries | Partial unique index on active deliveries per courier |
| Expired offer | `409 OFFER_NOT_AVAILABLE` |
| Order cancelled while searching or assigned | **Built (session 26, ADR-0019):** staff cancel the order (`POST /admin/orders/:id/cancel`); in the same transaction the delivery becomes `CANCELLED`, pending offers are withdrawn, the assignment ends as `CANCELLED`, a delivery PIN is superseded; the courier is told (`delivery.status_changed`, `DELIVERY_CANCELLED` notification); later courier actions → `409 ASSIGNMENT_NOT_CURRENT`. After pickup: `409 DELIVERY_ALREADY_PICKED_UP` |
| No courier available | Escalation after 5 offers or 5 min; manual assignment; customer ETA messaging |
| Concurrent cash-exposure violation | Courier row lock in the acceptance tx |
| `STORE_FIRST_THEN_PLATFORM` fallback | Store leg times out or is declined → platform leg. The confirmed customer total never changes; fee ownership switches to the platform with an audited adjustment (payments doc §4.4) |
| Courier loses connectivity | Actions are idempotent; resync from REST |
| Customer unreachable | D-009 flow above |
