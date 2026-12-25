# Domain state machines and cross-domain consistency

> **Status: APPROVED on 2026-12-11 (T-REQ-003)** against D-005 (with corrections), D-006, D-007, D-008, D-009, D-010, D-015, D-021 and D-035 (payments edges, owner-approved 2026-12-11). Reconciled with the code and database guards as of that date; the discrepancy list is in the T-REQ-003 session report.
>
> **Conditions still open:** **D-027** (pending-amendment timing) has no approved duration, no expiry-outcome default and no precedence rule against the D-006 deadline. The code implements the conservative reading described in [§1 Order revisions](#order-revisions-and-amendments-d-015) and is not final until the owner confirms. Compensation rates (D-007, D-009), accounting approval of the chart of accounts (D-013 conditions; the chart itself is built, ADR-0034) and online providers (D-018a) are also still open; code reads them from configuration.
>
> **Implementation status.** Built: cash ordering, delivery, cash custody and shortage review, reservations (commit, release, expiry, write-off, partial release), D-015 revisions and ASK_ME amendments, staff cancellation, the store's acceptance reminder (T-ORDER-016), and the online order path: `AWAITING_PAYMENT`, the payment window, capture and late events, refunds when an order ends ([payment-lifecycle](payment-lifecycle.md), [ADR-0036](adr/0036-payment-aggregate-and-lifecycle.md)). Card payment works in **test mode only**; production card payments stay disabled (D-018a). Settlements and payouts (section 5) are described and tracked in [settlement-lifecycle](settlement-lifecycle.md) and the T-SETTLEMENT-\* tasks. Sections marked "designed" are approved design, not behaviour you can call.
>
> Implementation follows the phase order in [`IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md).
> Five independently owned domains each keep their own state:
>
> | Domain | Owner module | State lives in |
> |---|---|---|
> | Ordering | `ordering` | `orders.status` |
> | Delivery | `delivery` | `deliveries.status` |
> | Payments | `payments` | `payments.status`, `refunds.status` |
> | Inventory reservations | `inventory` | `inventory_reservations.status` |
> | Ledger and settlement | `ledger` | ledger transactions (immutable), `settlements.status`, `payouts.status` |
>
> The customer sees a **computed projection** (section 6), not a sixth stored state. Dispatch mechanics are in [`delivery-lifecycle.md`](delivery-lifecycle.md); money in [`payments-and-settlements.md`](payments-and-settlements.md) and [`pricing-and-inventory.md`](pricing-and-inventory.md).

## Design rules

1. **Each domain changes only its own state**, through its own command service. A cross-domain effect happens either
   - in the **same database transaction**, by calling the owning module's command service (`tx` passed in), when the business operation must be atomic; or
   - through an **outbox event** (at-least-once; idempotent handler with `processed_messages`) for side effects that may lag: notifications, provider calls, analytics.
2. **Conditional updates with versions.** Every transition is `UPDATE … SET status=:to, version=version+1 WHERE id=:id AND status IN (:from) [AND deadline guard]`. Zero rows → `409 <DOMAIN>_STATE_CONFLICT` with the current state. Clients send `expectedStatus` (and may send `expectedVersion`) so a stale screen never applies an action to a newer state.
3. **History.** Every transition appends a history row: previous and new state, actor type and id, reason code, free-text note, time, request id. History rows are append-only.
4. **Deadlines live in PostgreSQL.** Every timed transition (quote expiry, payment window, acceptance deadline, offer TTL, amendment response) stores its deadline on the row. BullMQ delayed jobs make execution timely; a database sweeper (every ~30 s) is the safety net. **User actions re-check the deadline in the same conditional update**, so an action after the deadline fails even if the job has not run yet.
5. **Completion does not wait for money movement.** An order is commercially complete when delivery succeeded and the payment record required by its method exists. Merchant settlement and courier remittance are ledger concerns.
6. **Never edit posted money.** Corrections are reversing or adjusting ledger transactions with their own source ids.

## 1. Order (owner: ordering)

Every order gets its 8-digit [order number](adr/0050-order-numbers.md) from the database in the transaction that inserts it, whatever its first state, and keeps it in every state after (D-078, T-ORDER-015).

```mermaid
stateDiagram-v2
  [*] --> AWAITING_PAYMENT: online order
  [*] --> PLACED: cash order
  AWAITING_PAYMENT --> PLACED: payment policy met (initially: CAPTURED)
  AWAITING_PAYMENT --> CANCELLED: customer · payment FAILED/EXPIRED · payment window passed
  PLACED --> ACCEPTED: merchant, before acceptance_deadline
  PLACED --> REJECTED: merchant (reason)
  PLACED --> EXPIRED: acceptance_deadline passed (D-006)
  PLACED --> CANCELLED: customer (free) · support · admin · D-015 unavailable items, declined or timed-out amendment
  ACCEPTED --> PREPARING: merchant
  PREPARING --> READY: merchant
  ACCEPTED --> CANCELLED: support/admin with permission (reason)
  PREPARING --> CANCELLED: support/admin with permission (reason)
  READY --> CANCELLED: authorised intervention, only while delivery not picked up
  READY --> COMPLETED: delivery DELIVERED, or incident resolved DELIVERED_LATER_BY_SUPPORT (same tx)
  READY --> FULFILLMENT_FAILED: delivery incident resolved as failed (same tx, D-009)
```

| State | Meaning |
|---|---|
| `AWAITING_PAYMENT` | Online orders only. The store does not see the order. Has `payment_deadline`. |
| `PLACED` | Waiting for the store. Has `acceptance_deadline` (snapshotted when the order becomes `PLACED`) and `reminder_at`. |
| `ACCEPTED`, `PREPARING`, `READY` | Merchant progress. Goods in transit keep the order at `READY`; transit states belong to Delivery. |
| `COMPLETED` | Delivered and payment recorded. **Terminal.** |
| `REJECTED`, `EXPIRED`, `CANCELLED`, `FULFILLMENT_FAILED` | **Terminal.** Reason code required. |

- **Payment policy (D-005):** initially an online order becomes `PLACED` only after a confirmed **capture**. An authorise-then-capture flow needs an explicitly approved provider capability.
- **Payment recorded** for completion: cash payment `COLLECTED` (any collection outcome; a shortage opens a discrepancy, it does not block completion and never counts as full payment), or online payment `CAPTURED`.
- The plan's `PAYMENT_FAILED` order state is not used: the order is `CANCELLED` with reason `PAYMENT_FAILED`, and the failure lives in Payments.
- **Completion** also happens when a failed delivery's incident is resolved `DELIVERED_LATER_BY_SUPPORT` (the delivery stays `FAILED`; the order becomes `COMPLETED`, [delivery lifecycle](delivery-lifecycle.md#failed-delivery-after-pickup-d-009)). `FULFILLMENT_FAILED` is set when the incident is **resolved** as failed (not when it opens), by the system or by support/admin.

### Transitions, actors and side effects

Enforced in three places that must agree: `ORDER_TRANSITIONS` in `order-state.ts`, the `orders_guard` trigger (edges, acceptance deadline, version +1, immutable snapshot) and the conditional update in `OrderLifecycle.apply`. Actors still need the matching permission (merchant: `orders.handle` in the branch, 404 elsewhere; staff cancellation: `ORDERS_CANCEL`, see [authorization.md](authorization.md)).

| From → To | Actors (reason) | Guard | Side effects (same transaction) |
|---|---|---|---|
| `AWAITING_PAYMENT → PLACED` | system (payment policy met) | payment `CAPTURED` | Snapshot `acceptance_deadline` and `reminder_at` (both from the payment time, database clock), clear reservation `expires_at`, `order.placed` |
| `AWAITING_PAYMENT → CANCELLED` | customer, support, admin, system (`PAYMENT_FAILED`) | payment window or failure | Reservation released, payment closed or refunded ([payment-lifecycle](payment-lifecycle.md)) |
| `PLACED → ACCEPTED` | merchant | `now() < acceptance_deadline`; no `PENDING` amendment; `expectedVersion` | Delivery `PENDING` created with `dispatch_at` (D-008); `order.accepted` |
| `PLACED → REJECTED` | merchant (reason from `REJECT_REASONS`) | – | Reservations `RELEASED`; cash `VOIDED` |
| `PLACED → EXPIRED` | system (`ACCEPTANCE_TIMEOUT`) | `now() >= acceptance_deadline` | Reservations `RELEASED`; cash `VOIDED`; pending amendment `EXPIRED` |
| `PLACED → CANCELLED` | customer (`CUSTOMER_REQUEST`), support, admin | – | Reservations `RELEASED`; cash `VOIDED`; amendment `EXPIRED` |
| `PLACED → CANCELLED` | merchant, only `UNAVAILABLE_CANCEL_POLICY`, `UNAVAILABLE_MINIMUM_NOT_MET`, `UNAVAILABLE_NOTHING_REMAINS` | D-015 | as above |
| `PLACED → CANCELLED` | system, only `AMENDMENT_RESPONSE_TIMEOUT`, `UNAVAILABLE_*`; customer decline `AMENDMENT_DECLINED` | D-015 / D-027 | as above |
| `ACCEPTED → PREPARING`, `PREPARING → READY` | merchant | – | `READY`: delivery `dispatch_at` moves to now (`delivery.dispatch_due`) |
| `ACCEPTED`, `PREPARING`, `READY → CANCELLED` | support, admin (reason, explicit inventory choice) | delivery not `PICKED_UP` or later | Delivery `CANCELLED`, offers withdrawn, courier released, PIN superseded; reservations `RELEASED` or `WRITTEN_OFF` (choice); cash `VOIDED`; `order_cancellations` row; audit |
| `READY → COMPLETED` | system | delivery `DELIVERED` (or `DELIVERED_LATER_BY_SUPPORT`) | Cash `COLLECTED` and custody postings (cash orders); reservations already `COMMITTED` at pickup |
| `READY → FULFILLMENT_FAILED` | system, support, admin | incident resolved as failed | Cash `NOT_COLLECTED`; goods never return to stock automatically |

Every transition appends `order_status_history` (previous/new state, actor, reason, request id) and an `order.<status>` outbox event in the same transaction.

- **Terminal states never reopen.** Two mechanisms: the `orders_guard` trigger has no edge out of `COMPLETED`, `REJECTED`, `EXPIRED`, `CANCELLED` or `FULFILLMENT_FAILED`, and `OrderLifecycle.apply` locks the row and checks the same edge table. A late event (payment capture, expiry job, amendment response, courier action) is therefore a no-op or gets `409 ORDER_STATE_CONFLICT`. Late payment events are specified in [section 3](#3-payments-owner-payments) and [`payment-lifecycle.md`](payment-lifecycle.md).
- **One transaction.** `OrderLifecycle.apply` is the only way status changes. One transaction locks the order (`FOR UPDATE`), checks version and `expectedStatus`, validates edge, actor and reason, compares deadlines with the database clock, updates the order, appends history, expires a pending amendment when the order ends, applies the cross-domain effects and appends the outbox event. A revision or amendment that does not change status writes its own outbox event in the same transaction as the revision, the reservation change and the cash change.
- **Who wins a race.** Every competing action locks the order row first, so there is exactly one winner and the loser gets `409`:
  - merchant accept vs acceptance expiry: accept needs `now() < acceptance_deadline` and expiry needs `now() >= acceptance_deadline`, both on the database clock, repeated by the trigger;
  - merchant accept vs customer cancel, unavailable-items report or amendment response: all lock the order; accept also carries `expectedVersion`, so a revision made after the screen loaded makes the accept fail;
  - staff cancel vs courier pickup: both lock the order, then the delivery; cancellation is refused with `409 DELIVERY_ALREADY_PICKED_UP` once the delivery is `PICKED_UP` or later, and pickup is refused (`409`) once the order is not `READY`;
  - courier accepts an offer vs offer TTL: see [delivery lifecycle](delivery-lifecycle.md#offers-and-atomic-acceptance) (`expires_at > now()` inside the conditional update).

### Orders for a later time (T-ORDER-011, D-100 to D-116)

An order with a delivery window uses the same states. The window, its time zone, the travel time allowed for and the cancellation deadline are snapshotted at placement and immutable. Differences:

- **Answer (D-103):** `acceptance_deadline` is 30 minutes after placement, or after the store next opens, never later than the start of the window less preparation and travel. `reminder_at` is the usual delay after that answer time starts, or halfway to the deadline when the usual delay would miss it. Expiry is unchanged.
- **Cancel (D-109):** the customer cancels free while `PLACED`, and in `ACCEPTED` until `cancellation_deadline`. The second is the only new edge use: `ACCEPTED → CANCELLED` by `CUSTOMER`, in one transaction that releases stock, voids cash, releases the discount and cancels the delivery. It writes no `order_cancellations` row (history records the actor).
- **Preparing:** `ACCEPTED → PREPARING` is refused before `cancellation_deadline` (API and `orders_guard`).
- **Courier (D-110):** `dispatch_at` = the later of acceptance and `window start − travel − lead time`; `READY` does not pull it earlier.
- **Limits:** capacity per window is checked under a per-store advisory lock (D-107); open later orders have their own allowance, apart from orders for now (D-112).
- A closure, pause or switch-off after placement changes and cancels nothing (D-108).

### Reminder to the store (D-006, D-116, T-ORDER-016)

Every order gets `reminder_at` when it becomes `PLACED` (cash at placement, online at capture; 3 minutes by default, policy `order.acceptance`). When that time passes and the order still **waits for the store** (`PLACED`, the acceptance deadline not reached, no `PENDING` amendment, D-120), the worker reminds the store **once**:

- One transaction locks the order, re-checks the conditions on the database clock, inserts `order_reminders` (primary key `order_id`) and appends the outbox event `order.acceptance_reminder_due`. A second worker, a retried job or a restart finds the row and does nothing.
- A delayed job at `reminder_at` makes it timely; the order sweeper sends what a stopped worker missed. No reminder is sent after the deadline.
- The notification consumer checks again that the order still waits, then writes one in-app notification (`ORDER_AWAITING_ANSWER`, merchant web) for each member who may answer that store's orders. It changes no order state and no deadline.
- The portal alert and the staff list read the order itself, not the notification, so they are right even when the worker is behind ([api-contracts](api-contracts.md)).

### Order revisions and amendments (D-015)

Built in T-ORDER-007/008 ([ADR-0035](adr/0035-order-revisions-and-amendments.md)). Revisions and amendments exist only **while the order is `PLACED`**, before acceptance and before the snapshotted acceptance deadline. Since S6 they apply to cash and online-paid orders. A cash revision lowers the amount to collect (rounded to the market increment). An online revision keeps the exact payable and refunds the difference in the same transaction (`revision:<revisionId>`, [payment-lifecycle §4.6](payment-lifecycle.md)).

- The original item snapshot is immutable. An approved change appends an `order_revisions` row (effective lines, recomputed totals, commission, rounding). Reads show the latest revision as effective and keep the original `confirmedPayableMinor`. A proposal can never exceed the confirmed total (DB check).
- A branch member with `orders.handle` reports unavailable fixed-unit quantities and the order's `missing_items_policy` decides:
  - **REMOVE_AND_CONTINUE** appends a revision and, in the same transaction, reduces tracked reservations (`RELEASE_PARTIAL`) and the `EXPECTED` cash obligation. If the remainder fails the store or market minimum, the order is cancelled with `UNAVAILABLE_MINIMUM_NOT_MET`; if nothing remains, `UNAVAILABLE_NOTHING_REMAINS`.
  - **CANCEL_ORDER** cancels with `UNAVAILABLE_CANCEL_POLICY`.
  - **ASK_ME** creates one `PENDING` `order_amendments` row (unique per order) with `deadline_at` and an `on_expiry` action (`CANCEL` or `REMOVE_AND_CONTINUE`), both snapshotted from the market policy `ordering.amendments`, which has **no default** (`AMENDMENT_POLICY_NOT_CONFIGURED` until a market sets it).
  - Orders with no preference are refused and can be rejected.
- While an amendment is `PENDING` the merchant cannot accept (`409 AMENDMENT_PENDING`) and the customer status is `ACTION_REQUIRED`. Amendment states `PENDING → APPROVED | DECLINED | EXPIRED` are decided once (DB trigger):
  - an answer may name the proposal it was shown (`amendmentId`; another one pending → `409 AMENDMENT_CHANGED`), which the customer app always does;
  - customer approves: quantity and minimum are rechecked, then revision, reservations and cash change atomically;
  - customer declines: the order is cancelled with `AMENDMENT_DECLINED` in the same transaction;
  - the deadline passes (worker or sweeper, database clock): the snapshotted action runs, cancellation using `AMENDMENT_RESPONSE_TIMEOUT`;
  - the order ends for any other reason: the pending amendment becomes `EXPIRED` in the same transaction.
- **D-027 (open):** the response deadline is capped at the acceptance deadline, and when both pass the order expiry wins and also expires the amendment. Accepting never extends the D-006 deadline. No duration, expiry outcome or precedence rule is approved, so this conservative implementation needs owner confirmation.

## 2. Delivery (owner: delivery)

```mermaid
stateDiagram-v2
  [*] --> PENDING: order ACCEPTED (dispatch_at computed, D-008)
  PENDING --> SEARCHING: dispatch_at reached (or manual)
  SEARCHING --> ASSIGNED: courier accepts offer · manual assignment
  ASSIGNED --> SEARCHING: courier released before pickup
  ASSIGNED --> AT_STORE: courier arrived
  AT_STORE --> SEARCHING: courier released before pickup
  AT_STORE --> PICKED_UP: order READY + courier confirms pickup
  PICKED_UP --> EN_ROUTE: courier departs
  EN_ROUTE --> DELIVERED: handover confirmed (PIN when required)
  PICKED_UP --> FAILED: incident (D-009)
  EN_ROUTE --> FAILED: incident (D-009)
  FAILED --> RETURNED: goods returned to the store and confirmed
  PENDING --> CANCELLED
  SEARCHING --> CANCELLED
  ASSIGNED --> CANCELLED
  AT_STORE --> CANCELLED
```

- One spelling everywhere: `PENDING, SEARCHING, ASSIGNED, AT_STORE, PICKED_UP, EN_ROUTE, DELIVERED, FAILED, RETURNED, CANCELLED` (schema, domain, API, SQL, tests). There is **no `OFFERING` state**; offers are rows in `delivery_offers` while the delivery is `SEARCHING`.
- **Enforcement:** `DELIVERY_EDGES` in `delivery-state.ts` and the `deliveries_guard` trigger (same ten edges, version +1, immutable snapshot) agree with the diagram. Courier actions lock the order, then the delivery, and carry `expectedStatus` and the current assignment id. Every transition appends `delivery_status_history`. Full actor, guard and side-effect detail is in [`delivery-lifecycle.md`](delivery-lifecycle.md#transitions-actors-and-side-effects).
- **Terminal:** `DELIVERED`, `RETURNED`, `CANCELLED`. `FAILED` is terminal for the delivery attempt but leaves an open incident until support resolves it; the only edge out of `FAILED` is `RETURNED`.
- **Escalation** is an attribute (`escalated_at`) on `SEARCHING`.
- **`FAILED` does not mean returned or disposed of.** It means the delivery attempt failed. Goods custody and the resolution live in a `delivery_incidents` row (`OPEN → RESOLVED`, resolution `RETURNED_TO_STORE | DISPOSED | LOST | DELIVERED_LATER_BY_SUPPORT`, responsible party, evidence). Only a confirmed return moves the delivery to `RETURNED`. `DISPOSED`/`LOST`/`DELIVERED_LATER_BY_SUPPORT` keep the delivery `FAILED` with the incident resolution; the last one completes the order instead of failing it.
- **Assignment history:** every offer, assignment, release and custody transfer stays in `delivery_offers`, `delivery_assignments` and `delivery_status_history`. After pickup, only authorised staff can change the courier, and the custody transfer is recorded with both couriers and a reason.

## 3. Payments (owner: payments)

Cash and online payments share the `payments` table but use **separate state sets**; refunds are separate `refunds` rows and never overwrite the payment.

```mermaid
stateDiagram-v2
  state "Cash" as cash {
    [*] --> EXPECTED: order placed (expected_minor = rounded cash total)
    EXPECTED --> COLLECTED: collection recorded (collected_minor, outcome)
    EXPECTED --> VOIDED: order cancelled/rejected/expired before handover
    EXPECTED --> NOT_COLLECTED: delivery failed / customer refused
  }
  state "Online" as online {
    [*] --> PENDING
    PENDING --> REQUIRES_ACTION
    REQUIRES_ACTION --> PENDING
    PENDING --> AUTHORIZED: only with an approved auth/capture provider
    PENDING --> CAPTURED
    AUTHORIZED --> CAPTURED
    PENDING --> FAILED
    REQUIRES_ACTION --> FAILED
    PENDING --> EXPIRED
    AUTHORIZED --> VOIDED
    PENDING --> UNKNOWN: provider call timed out
    UNKNOWN --> CAPTURED: reconciliation
    UNKNOWN --> FAILED: reconciliation
    REQUIRES_ACTION --> CAPTURED: D-035 (ADR-0036)
    REQUIRES_ACTION --> UNKNOWN: D-035
    REQUIRES_ACTION --> EXPIRED: D-035
    UNKNOWN --> REQUIRES_ACTION: D-035
    UNKNOWN --> PENDING: D-035
    UNKNOWN --> EXPIRED: D-035
    PENDING --> VOIDED: D-035 (order closed before capture)
    REQUIRES_ACTION --> VOIDED: D-035
    UNKNOWN --> VOIDED: D-035
  }
```

> The edges marked "D-035" come from the online design ([ADR-0036](adr/0036-payment-aggregate-and-lifecycle.md), [payment-lifecycle.md §2.1](payment-lifecycle.md#21-online-obligation-payments-where-method--online)). They extend the approved D-005 online set and were **approved by the owner on 2026-12-11 as D-035**. The obligation mirrors its provider attempt, so it needs these edges; `VOIDED` here means the obligation was withdrawn because the order closed, while an `UNKNOWN` attempt keeps being reconciled.

- **Cash collection outcome** (`collection_outcome` on `COLLECTED`): `EXACT`, `SHORT`, `OVER`, `DISPUTED`. `expected_minor` and `collected_minor` are stored separately; `SHORT`/`OVER`/`DISPUTED` open a `cash_discrepancies` row (section 4 of the payments doc). Change returned at the door is recorded as `change_returned_minor` and does not create an overpayment.
- **Refunds:** `REQUESTED → PROCESSING → SUCCEEDED | FAILED | UNKNOWN` (`UNKNOWN → SUCCEEDED | FAILED` by reconciliation). A refund is **never `SUCCEEDED` before provider confirmation** (online) or a recorded cash disbursement. `refunded_minor` and the derived `PARTIALLY_REFUNDED`/`REFUNDED` badge come from succeeded refunds.
- **Late and out-of-order provider events:** transitions are forward-only and keyed by provider event id. A capture arriving after the order was cancelled does not reopen the order: the payment becomes `CAPTURED` and an automatic full refund is requested (same transaction creates the `refunds` row, the provider call runs from the outbox).

## 4. Inventory reservation (owner: inventory; `TRACKED` stores only, D-010)

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: order created (reserve atomically)
  ACTIVE --> COMMITTED: delivery PICKED_UP (stock leaves the store)
  ACTIVE --> RELEASED: rejected / expired / cancelled with goods usable, or partial quantity reduced to zero
  ACTIVE --> EXPIRED: order still AWAITING_PAYMENT when payment_deadline passed
  ACTIVE --> WRITTEN_OFF: cancelled after preparation, goods unusable (reason)
```

| Edge | Trigger / actor | Code |
|---|---|---|
| (create) `ACTIVE` | Order created; one reservation per order and item (unique), stock lock in deterministic order | `InventoryService.reserve` |
| `ACTIVE → COMMITTED` | Courier picks up (same transaction as `AT_STORE → PICKED_UP`); movement `SALE` | `courier-delivery.service.ts` |
| `ACTIVE → RELEASED` | Reject, acceptance expiry, customer cancel, staff cancel with `RELEASE`; movement `RELEASE` | `OrderLifecycle.apply`, `staff-orders.ts` |
| `ACTIVE → WRITTEN_OFF` | Staff cancel of an `ACCEPTED`/`PREPARING`/`READY` order with `WRITE_OFF` (reason); movement `WRITE_OFF` | `staff-orders.ts` |
| partial release | D-015 removal; movement `RELEASE_PARTIAL`, quantity reduced (`RELEASED` at zero) | `order-revisions.ts` |
| `ACTIVE → EXPIRED` | Payment window passed on an `AWAITING_PAYMENT` order (order cancelled `PAYMENT_EXPIRED`); movement `RELEASE` | `InventoryService.release` via `OrderLifecycle.apply` |

`COMMITTED`, `RELEASED`, `EXPIRED` and `WRITTEN_OFF` are terminal. Only `ACTIVE` reservations change (conditional update on `status='ACTIVE'`). The `inventory_reservations_guard` trigger enforces the same edges: a row starts `ACTIVE`, a terminal row is frozen, `EXPIRED` needs a passed `expires_at`, a quantity never grows and rows are never deleted. CHECKs (`quantity > 0`, `reserved <= on_hand`, non-negative) and immutable movements also apply. Goods returned after a failed delivery are **not** un-committed: stock only comes back through a manual adjustment with a reason (D-009, D-010).

- **The reservation deadline follows the order.** Only reservations of orders still `AWAITING_PAYMENT` have an `expires_at` (the payment window). When the order becomes `PLACED`, `expires_at` is cleared in the same transaction. The sweeper's condition joins the order: `reservation.status='ACTIVE' AND expires_at < now() AND order.status='AWAITING_PAYMENT'`. A reservation is never released because an old deadline passed after payment succeeded or the store accepted.
- **Partial change (D-015):** removing an unavailable quantity releases only that part (`reserved -= qty`, movement `RELEASE_PARTIAL`, reservation quantity reduced, history kept).
- Every change writes an `inventory_movements` row; reserved never exceeds on hand, nothing goes negative (DB CHECKs).
- `AVAILABILITY_ONLY` stores create no reservations; availability is a flag checked at quote and order time.

## 5. Settlement and payouts (owner: ledger)

> **Designed, not built (T-SETTLEMENT-\*).** There are no `settlements` or `payouts` tables yet. What exists today is the immutable ledger ([ADR-0009](adr/0009-ledger.md)), cash custody postings, courier cash handovers, the discrepancy review and the daily cash reconciliation (section 5a). The two diagrams below are the approved target. The detailed design ([`settlement-lifecycle.md`](settlement-lifecycle.md) §4–§5, [ADR-0038](adr/0038-posting-rules-settlements-and-payouts.md)) adds proposed states and edges for partial payouts, carried balances, cancellation and bank returns (**D-036, open**).

```mermaid
stateDiagram-v2
  [*] --> DRAFT: period closed, lines computed from ledger balances
  DRAFT --> VOIDED: recomputed or abandoned (draft only)
  DRAFT --> PENDING_APPROVAL: preparer submits
  PENDING_APPROVAL --> DRAFT: material change (approval invalidated)
  PENDING_APPROVAL --> APPROVED: a different authorised person approves (D-017b)
  APPROVED --> PAID: outstanding = 0 after succeeded payouts
```

Payouts are separate rows, one settlement can have several (partial payouts):

```mermaid
stateDiagram-v2
  [*] --> PREPARED: preparer
  PREPARED --> APPROVED: independent approver (never the preparer, through any role)
  APPROVED --> PROCESSING: sent to bank/provider or cash handover started
  PROCESSING --> SUCCEEDED
  PROCESSING --> FAILED: retryable (new payout row for the retry)
  PROCESSING --> UNKNOWN: no confirmation; reconciliation decides
  UNKNOWN --> SUCCEEDED
  UNKNOWN --> FAILED
```

- `outstanding_minor = approved total − Σ succeeded payouts`. A settlement is `PAID` only at zero outstanding; there is no "paid" with money still owed.
- A settlement line can never change after `APPROVED`; corrections are adjustment lines in a later settlement.
- Manual ledger corrections use the same four-eyes rule (D-017b).

### 5a. Courier cash custody, closing and reconciliation (built)

Cash obligation (`payments`, section 3) and custody are separate from settlements. Courier cash in hand = collected cash − recorded handovers; it counts toward the D-012 exposure limit.

- **Collection** happens in the `delivered` transaction: payment `EXPECTED → COLLECTED` with `collection_outcome` (`EXACT`/`SHORT`/`OVER`/`DISPUTED`), custody postings per delivery mode, and a `cash_discrepancies` row when the outcome is not exact (`CUSTOMER_COLLECTION_SHORTAGE`, `OVERPAYMENT_KEPT`, `DISPUTED_COLLECTION`).
- **Handover** (`courier_cash_handovers`, immutable): Finance records cash received from the courier (`recordHandover`), reducing cash in hand.
- **Closing** (`close`): Finance enters the counted amount against `expectedHeldMinor` (stale value → conflict). The counted amount is handed in; any shortage becomes a `COURIER_REMITTANCE_SHORTAGE` discrepancy with a reason. Audited.
- **Discrepancy review** (four eyes by user id, D-017b), `cash_discrepancies.status`:

```mermaid
stateDiagram-v2
  [*] --> OPEN: shortage, overpayment or dispute recorded
  OPEN --> PROPOSED: propose COURIER_RESPONSIBLE or WRITE_OFF (reason 3–500 chars)
  PROPOSED --> RESOLVED: a different user approves
  PROPOSED --> OPEN: a different user rejects
```

  Only shortages are resolvable; overpayments and disputes without a shortage stay `OPEN` until the refund and dispute flows exist. Shortages are never automatically courier debt (D-012). A proposer can never approve or reject their own proposal (`FOUR_EYES_REQUIRED`).
- **Daily reconciliation** (`courier_cash_reconciliations`, unique per courier, market and business date): a snapshot of cash held, ledger balance, open shortages, oldest held time and an `overdue` flag, written by a worker job in the market's time zone.
- Verification of remittances by a separate `RECORDED → VERIFIED | DISCREPANCY` record is **not** a separate state machine: the handover is immutable and differences live in `cash_discrepancies`.

## 6. Customer-facing status (computed on the server)

Evaluated **top to bottom; the first matching rule wins**, so overlapping combinations always give one answer. Clients receive `customerStatus` and never derive it.

| # | Condition | `customerStatus` |
|---|---|---|
| 1 | Order `CANCELLED`/`REJECTED`/`EXPIRED` and a refund exists | `CANCELLED_REFUND_<refund state>` (`PENDING` for requested/processing/unknown) |
| 2 | Order `CANCELLED` / `REJECTED` / `EXPIRED` | `CANCELLED` / `REJECTED_BY_STORE` / `STORE_DID_NOT_RESPOND` |
| 3 | Order `FULFILLMENT_FAILED` | `DELIVERY_FAILED` |
| 4 | Order `COMPLETED` | `DELIVERED` |
| 5 | Delivery `FAILED` (incident open) | `DELIVERY_PROBLEM` |
| 6 | Delivery `PICKED_UP` or `EN_ROUTE` | `ON_THE_WAY` |
| 7 | Order `AWAITING_PAYMENT` | `COMPLETING_PAYMENT` |
| 8 | Pending order amendment (only while `PLACED`) | `ACTION_REQUIRED` |
| 9 | Order `PLACED` | `WAITING_FOR_STORE` |
| 10 | Order `READY`, delivery `PENDING`/`SEARCHING` | `READY_FINDING_COURIER` |
| 11 | Order `READY`, delivery `ASSIGNED`/`AT_STORE` | `READY_COURIER_ASSIGNED` |
| 12 | Order `ACCEPTED` with a delivery window | `SCHEDULED` (with `courierAssigned` as below) |
| 13 | Order `ACCEPTED`/`PREPARING` | `BEING_PREPARED` (with `courierAssigned: true` when delivery is `ASSIGNED`/`AT_STORE`) |

## 7. Cross-domain transition matrix

"Same tx" = one database transaction through the owning modules' command services. "Event" = outbox event (at-least-once, idempotent consumer). Every row also writes the owning domain's history row and an audit entry for staff actors.

| # | Transition | Actor | Guard (source, concurrency) | Inventory | Payment | Delivery | Ledger | Tx / events | Retry & recovery |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Place cash order | Customer (verified phone, D-021 limits) | Quote valid and unchanged (else `409 QUOTE_CHANGED`); store open; idempotency key + unique `(customer_id, idempotency_key)`; active-cash-order limit checked under a per-customer advisory lock | Reserve (`ACTIVE`, no deadline) | Cash `EXPECTED` = rounded total | – | – | Same tx; `order.placed`, acceptance timer job | Retry returns the stored response; timer recreated by sweeper |
| 2 | Place online order *(test mode only)* | Customer | As 1 | Reserve with `expires_at = payment_deadline` | Online `PENDING` | – | – | Same tx; no provider call | Design change ([ADR-0036](adr/0036-payment-aggregate-and-lifecycle.md)): the hosted session is created synchronously by a separate customer call, after the attempt is committed and with its idempotency key; `UNKNOWN` → reconciliation |
| 3 | Payment captured | Provider webhook (verified, de-duplicated) | Payment `PENDING/REQUIRES_ACTION/UNKNOWN`; order `AWAITING_PAYMENT` | Clear `expires_at` | → `CAPTURED` | – | Dr provider clearing, Cr customer prepayments | Same tx; order → `PLACED`, acceptance deadline snapshotted; `order.placed` | Duplicate event = no-op |
| 4 | Payment captured after order cancelled | Webhook | Order terminal | – | → `CAPTURED`; refund `REQUESTED` (full) | – | Capture posting; refund liability | Same tx; `refund.initiate` | Refund retried by job; never reopens the order |
| 5 | Payment failed / expired / window passed | Webhook, sweeper | Order `AWAITING_PAYMENT`, `payment_deadline` passed (sweeper) | → `EXPIRED`/`RELEASED` | → `FAILED`/`EXPIRED` | – | – | Same tx; order → `CANCELLED (PAYMENT_FAILED)` | Sweeper idempotent |
| 6 | Customer cancels | Customer | Order `AWAITING_PAYMENT`/`PLACED` | → `RELEASED` | Cash → `VOIDED`; online: void or full refund | – | Refund liability if captured | Same tx; notifications | – |
| 7 | Merchant accepts | Merchant member with branch scope | Order `PLACED` **and `now() < acceptance_deadline`** | – | – | Create `PENDING` (`dispatch_at` from prep + arrival estimates) | – | Same tx; `order.accepted`, dispatch timer | Accept vs expiry are mutually exclusive conditional updates |
| 8 | Merchant rejects | Merchant member | Order `PLACED` | → `RELEASED` | Cash `VOIDED`; online full refund/void | – | Refund liability if captured | Same tx | – |
| 9 | Acceptance timeout | System (job or sweeper) | Order `PLACED` **and `now() >= acceptance_deadline`** | → `RELEASED` | Cash `VOIDED`; online full refund/void | – | Refund liability if captured | Same tx; notify customer and merchant | Late merchant accept gets `409` |
| 10 | Support/admin cancels after acceptance | Staff with permission | Order `ACCEPTED`/`PREPARING`/`READY` and delivery not `PICKED_UP` or later | `RELEASED` if usable, else `WRITTEN_OFF` (explicit choice, reason) | Cash `VOIDED`; online refund per policy | → `CANCELLED` (offers withdrawn, courier released) | Refund liability; compensation postings only under an approved policy | Same tx; audit | Courier action after cancel → `409` **Built in session 26 (ADR-0019)** for cash orders: `POST /admin/orders/:id/cancel`; online orders refused until refunds exist |
| 11 | Partial availability (grocery, D-015) | Merchant member (`orders.handle`) | Order `PLACED` before `acceptance_deadline`; cash only; the order's `missing_items_policy` decides | `RELEASE_PARTIAL` (reservation reduced; whole cancel releases all) | Cash: new `expected_minor` (re-rounded). Online: refused until T-PAYMENT-004 | – | None for cash | Same tx: revision + reservations + cash + outbox (remove-and-continue), or cancel, or amendment `PENDING` (ask me) | Amendment `deadline_at` job and sweeper (database clock) apply the snapshotted market action; order expiry wins (D-027) |
| 12 | Courier accepts offer | Courier (eligible) | Offer `PENDING`, `expires_at > now()`, delivery `SEARCHING`, order not terminal, courier row locked for the cash-exposure check, no active delivery | – | – | → `ASSIGNED`; courier payout snapshotted | – | Same tx; `delivery.assigned` | Losers get `409` |
| 13 | Pickup | Assigned courier | Delivery `AT_STORE`, order `READY` | → `COMMITTED` (movement `SALE`) | – | → `PICKED_UP` | – | Same tx | Idempotent by key |
| 14 | Delivered (cash) | Assigned courier (PIN if required) | Delivery `EN_ROUTE`; collection recorded in the same request | – | → `COLLECTED` (+ discrepancy if not exact) | → `DELIVERED` | Custody posting per delivery mode (payments doc §4) | Same tx; order → `COMPLETED` | Idempotent by key; resync via `expectedStatus` |
| 15 | Delivered (online) | Assigned courier with PIN | Delivery `EN_ROUTE` | – | – | → `DELIVERED` | Dr customer prepayments, Cr merchant payable / revenue | Same tx; order → `COMPLETED` | – |
| 16 | Delivery incident | Assigned courier, support | Delivery `PICKED_UP`/`EN_ROUTE`; D-009 contact attempts and wait for `CUSTOMER_UNREACHABLE` | Reservation stays `COMMITTED` | Cash stays `EXPECTED` until resolution | → `FAILED`; incident `OPEN`; courier keeps the assignment | – | Same tx; order stays `READY` | – |
| 17 | Incident resolved | Support with permission | Incident `OPEN` | None automatic: the reservation is already `COMMITTED`; returned goods re-enter stock only by a manual adjustment with a reason (D-009, D-010) | `NOT_COLLECTED` (or `COLLECTED` for `DELIVERED_LATER_BY_SUPPORT`); online refund per policy | `RETURNED` only on confirmed return; otherwise stays `FAILED` | Compensation and loss postings per approved policy (none approved) | Same tx; order → `FULFILLMENT_FAILED`, or `COMPLETED` for `DELIVERED_LATER_BY_SUPPORT` | – |
| 18 | Settlement period close | Job | Period not yet closed (unique per party+period) | – | – | – | Settlement `DRAFT` from ledger balances | Job | Re-run produces the same draft or none |
| 19 | Payout | Preparer, then a different approver | Settlement `APPROVED`; payout `PREPARED` → `APPROVED` by a different user | – | – | – | Dr payable, Cr bank/provider clearing on `SUCCEEDED` | Same tx per step; provider call from outbox | `UNKNOWN` → reconciliation; retries are new payout rows |

## 8. Cancellation matrix (D-007, approved)

No customer cancellation fees in the MVP.

| Order state | Customer | Merchant | Support | Admin | System |
|---|---|---|---|---|---|
| `AWAITING_PAYMENT` | ✅ free | – | ✅ | ✅ | ✅ payment window |
| `PLACED` | ✅ free | ✅ as **reject** with reason; ✅ cancel only for D-015 `UNAVAILABLE_*` reasons | ✅ | ✅ | ✅ acceptance timeout; ✅ `AMENDMENT_RESPONSE_TIMEOUT` / `UNAVAILABLE_*` (D-015); customer decline of an amendment cancels with `AMENDMENT_DECLINED` |
| `ACCEPTED`, a later order before its cancellation deadline | ✅ free (D-109) | request via support | ✅ within permission, reason | ✅ | – |
| `ACCEPTED` / `PREPARING` | request via support | request via support | ✅ within permission, reason | ✅ | – |
| `READY`, not picked up | request via support | request via support | ✅ authorised intervention | ✅ | – |
| After pickup | delivery incident workflow | delivery incident workflow | incident workflow (support/admin may also resolve `READY → FULFILLMENT_FAILED`) | incident workflow | – |
| `COMPLETED` | complaint, compensation and refund are separate operations | – | – | – | – |

Each cancellation records: actor, reason, previous and new state, time, inventory disposition, payment consequence, courier compensation, merchant compensation and financial responsibility. Compensation amounts come from approved, versioned policies; none is approved yet, so the default is "none, flag for review".

## 9. Scenario handling summary

| Scenario | Handling |
|---|---|
| Price, stock or fees changed after quote | `409 QUOTE_CHANGED` with a new quote (D-016) |
| Quote expired (default 5 min) | `409 QUOTE_CHANGED` with a fresh quote |
| Store closed or busy during checkout | Re-checked in the creation transaction → `422 STORE_CLOSED` / `STORE_BUSY` |
| Duplicate submission or network retry | `IdempotencyService.execute` plus unique `(customer_id, idempotency_key)` on `orders` |
| Merchant accepts at the same moment as expiry | Mutually exclusive conditional updates on `acceptance_deadline`; exactly one wins |
| Courier action after cancellation or reassignment | `409 DELIVERY_STATE_CONFLICT` / `ASSIGNMENT_NOT_CURRENT` |
| Customer edits or deletes an address | The order keeps its own address snapshot |
| Grocery item partially unavailable | Row 11 (D-015), only before acceptance |
| Slow preparation | Admin alert at prep ETA + threshold. No automatic cancellation. |
| Unverified phone or cash limits exceeded | `403 PHONE_NOT_VERIFIED` / `422 CASH_ORDER_LIMIT`, `CASH_ORDER_VALUE_LIMIT`, `CASH_ORDER_FREQUENCY_LIMIT` (D-021; the value and frequency limits are optional, checked at placement only and never cancel an accepted order) |
