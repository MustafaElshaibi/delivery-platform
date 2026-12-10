# Domain state machines and cross-domain consistency

## D-015 unavailable items before acceptance

While PLACED and before the snapshotted D-006 acceptance deadline, a branch member with `orders.handle` may report unavailable fixed-unit quantities. The original order and item snapshots stay immutable. REMOVE_AND_CONTINUE appends an approved revision and atomically reduces tracked reservations and the EXPECTED cash obligation; a failed minimum or empty remainder cancels with `UNAVAILABLE_MINIMUM_NOT_MET` or `UNAVAILABLE_NOTHING_REMAINS`. CANCEL_ORDER cancels with `UNAVAILABLE_CANCEL_POLICY`. ASK_ME is refused until the D-027 amendment timing decision and part 3; older orders without a preference are refused and can be rejected. Online payment adjustments await T-PAYMENT-004. Reads show the latest approved revision as effective and retain the original `confirmedPayableMinor`.

> **Status: APPROVED (D-005 with corrections, D-006, D-007, D-015, D-021; session 10).** Implementation follows the phase order in [`IMPLEMENTATION_PLAN.md`](../IMPLEMENTATION_PLAN.md).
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

```mermaid
stateDiagram-v2
  [*] --> AWAITING_PAYMENT: online order
  [*] --> PLACED: cash order
  AWAITING_PAYMENT --> PLACED: payment policy met (initially: CAPTURED)
  AWAITING_PAYMENT --> CANCELLED: customer · payment FAILED/EXPIRED · payment window passed
  PLACED --> ACCEPTED: merchant, before acceptance_deadline
  PLACED --> REJECTED: merchant (reason)
  PLACED --> EXPIRED: acceptance_deadline passed (D-006)
  PLACED --> CANCELLED: customer (free) · support · admin
  ACCEPTED --> PREPARING: merchant
  PREPARING --> READY: merchant
  ACCEPTED --> CANCELLED: support/admin with permission (reason)
  PREPARING --> CANCELLED: support/admin with permission (reason)
  READY --> CANCELLED: authorised intervention, only while delivery not picked up
  READY --> COMPLETED: delivery DELIVERED + payment recorded (same tx)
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
- **Order revisions (D-015):** the original snapshot is immutable. A partial-fulfilment change creates an `order_revisions` row (items removed, recomputed totals, approved by whom). Pending customer confirmation is an `order_amendments` row `PENDING → APPROVED | DECLINED | EXPIRED` with a `respond_by` deadline; the order stays `ACCEPTED`/`PREPARING` meanwhile.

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
    REQUIRES_ACTION --> CAPTURED: proposed (ADR-0036, D-035)
    REQUIRES_ACTION --> UNKNOWN: proposed
    REQUIRES_ACTION --> EXPIRED: proposed
    UNKNOWN --> REQUIRES_ACTION: proposed
    UNKNOWN --> PENDING: proposed
    UNKNOWN --> EXPIRED: proposed
    PENDING --> VOIDED: proposed (order closed before capture)
    REQUIRES_ACTION --> VOIDED: proposed
    UNKNOWN --> VOIDED: proposed
  }
```

> The edges marked "proposed" come from the online design ([ADR-0036](adr/0036-payment-aggregate-and-lifecycle.md), [payment-lifecycle.md §2.1](payment-lifecycle.md#21-online-obligation-payments-where-method--online)). They extend the approved D-005 online set and await owner approval as **D-035**. The obligation mirrors its provider attempt, so it needs these edges; `VOIDED` here means the obligation was withdrawn because the order closed, while an `UNKNOWN` attempt keeps being reconciled.

- **Cash collection outcome** (`collection_outcome` on `COLLECTED`): `EXACT`, `SHORT`, `OVER`, `DISPUTED`. `expected_minor` and `collected_minor` are stored separately; `SHORT`/`OVER`/`DISPUTED` open a `cash_discrepancies` row (section 4 of the payments doc). Change returned at the door is recorded as `change_returned_minor` and does not create an overpayment.
- **Refunds:** `REQUESTED → PROCESSING → SUCCEEDED | FAILED | UNKNOWN` (`UNKNOWN → SUCCEEDED | FAILED` by reconciliation). A refund is **never `SUCCEEDED` before provider confirmation** (online) or a recorded cash disbursement. `refunded_minor` and the derived `PARTIALLY_REFUNDED`/`REFUNDED` badge come from succeeded refunds.
- **Late and out-of-order provider events:** transitions are forward-only and keyed by provider event id. A capture arriving after the order was cancelled does not reopen the order: the payment becomes `CAPTURED` and an automatic full refund is requested (same transaction creates the `refunds` row, the provider call runs from the outbox).

## 4. Inventory reservation (owner: inventory; `TRACKED` stores only, D-010)

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: order created (reserve atomically)
  ACTIVE --> COMMITTED: delivery PICKED_UP (stock leaves the store)
  ACTIVE --> RELEASED: rejected / expired / cancelled with goods usable
  ACTIVE --> EXPIRED: order still AWAITING_PAYMENT when payment_deadline passed
  ACTIVE --> WRITTEN_OFF: cancelled after preparation, goods unusable (reason)
```

- **The reservation deadline follows the order.** Only reservations of orders still `AWAITING_PAYMENT` have an `expires_at` (the payment window). When the order becomes `PLACED`, `expires_at` is cleared in the same transaction. The sweeper's condition joins the order: `reservation.status='ACTIVE' AND expires_at < now() AND order.status='AWAITING_PAYMENT'`. A reservation is never released because an old deadline passed after payment succeeded or the store accepted.
- **Partial change (D-015):** removing an unavailable quantity releases only that part (`reserved -= qty`, movement `RELEASE_PARTIAL`, reservation quantity reduced, history kept).
- Every change writes an `inventory_movements` row; reserved never exceeds on hand, nothing goes negative (DB CHECKs).
- `AVAILABILITY_ONLY` stores create no reservations; availability is a flag checked at quote and order time.

## 5. Settlement and payouts (owner: ledger)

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
- **Courier cash remittance** is a separate record: `RECORDED → VERIFIED | DISCREPANCY` (daily reconciliation in the pilot).
- Manual ledger corrections use the same four-eyes rule (D-017b).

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
| 8 | Order `PLACED` | `WAITING_FOR_STORE` |
| 9 | Pending order amendment | `ACTION_REQUIRED` |
| 10 | Order `READY`, delivery `PENDING`/`SEARCHING` | `READY_FINDING_COURIER` |
| 11 | Order `READY`, delivery `ASSIGNED`/`AT_STORE` | `READY_COURIER_ASSIGNED` |
| 12 | Order `ACCEPTED`/`PREPARING` | `BEING_PREPARED` (with `courierAssigned: true` when delivery is `ASSIGNED`/`AT_STORE`) |

## 7. Cross-domain transition matrix

"Same tx" = one database transaction through the owning modules' command services. "Event" = outbox event (at-least-once, idempotent consumer). Every row also writes the owning domain's history row and an audit entry for staff actors.

| # | Transition | Actor | Guard (source, concurrency) | Inventory | Payment | Delivery | Ledger | Tx / events | Retry & recovery |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Place cash order | Customer (verified phone, D-021 limits) | Quote valid and unchanged (else `409 QUOTE_CHANGED`); store open; idempotency key + unique `(customer_id, idempotency_key)`; active-cash-order limit checked under a per-customer advisory lock | Reserve (`ACTIVE`, no deadline) | Cash `EXPECTED` = rounded total | – | – | Same tx; `order.placed`, acceptance timer job | Retry returns the stored response; timer recreated by sweeper |
| 2 | Place online order | Customer | As 1 | Reserve with `expires_at = payment_deadline` | Online `PENDING` | – | – | Same tx; no provider call | Design change ([ADR-0036](adr/0036-payment-aggregate-and-lifecycle.md)): the hosted session is created synchronously by a separate customer call, after the attempt is committed and with its idempotency key; `UNKNOWN` → reconciliation |
| 3 | Payment captured | Provider webhook (verified, de-duplicated) | Payment `PENDING/REQUIRES_ACTION/UNKNOWN`; order `AWAITING_PAYMENT` | Clear `expires_at` | → `CAPTURED` | – | Dr provider clearing, Cr customer prepayments | Same tx; order → `PLACED`, acceptance deadline snapshotted; `order.placed` | Duplicate event = no-op |
| 4 | Payment captured after order cancelled | Webhook | Order terminal | – | → `CAPTURED`; refund `REQUESTED` (full) | – | Capture posting; refund liability | Same tx; `refund.initiate` | Refund retried by job; never reopens the order |
| 5 | Payment failed / expired / window passed | Webhook, sweeper | Order `AWAITING_PAYMENT`, `payment_deadline` passed (sweeper) | → `EXPIRED`/`RELEASED` | → `FAILED`/`EXPIRED` | – | – | Same tx; order → `CANCELLED (PAYMENT_FAILED)` | Sweeper idempotent |
| 6 | Customer cancels | Customer | Order `AWAITING_PAYMENT`/`PLACED` | → `RELEASED` | Cash → `VOIDED`; online: void or full refund | – | Refund liability if captured | Same tx; notifications | – |
| 7 | Merchant accepts | Merchant member with branch scope | Order `PLACED` **and `now() < acceptance_deadline`** | – | – | Create `PENDING` (`dispatch_at` from prep + arrival estimates) | – | Same tx; `order.accepted`, dispatch timer | Accept vs expiry are mutually exclusive conditional updates |
| 8 | Merchant rejects | Merchant member | Order `PLACED` | → `RELEASED` | Cash `VOIDED`; online full refund/void | – | Refund liability if captured | Same tx | – |
| 9 | Acceptance timeout | System (job or sweeper) | Order `PLACED` **and `now() >= acceptance_deadline`** | → `RELEASED` | Cash `VOIDED`; online full refund/void | – | Refund liability if captured | Same tx; notify customer and merchant | Late merchant accept gets `409` |
| 10 | Support/admin cancels after acceptance | Staff with permission | Order `ACCEPTED`/`PREPARING`/`READY` and delivery not `PICKED_UP` or later | `RELEASED` if usable, else `WRITTEN_OFF` (explicit choice, reason) | Cash `VOIDED`; online refund per policy | → `CANCELLED` (offers withdrawn, courier released) | Refund liability; compensation postings only under an approved policy | Same tx; audit | Courier action after cancel → `409` **Built in session 26 (ADR-0019)** for cash orders: `POST /admin/orders/:id/cancel`; online orders refused until refunds exist |
| 11 | Partial availability (grocery) | Merchant member | Order `ACCEPTED`/`PREPARING`; preference decides | Partial release | Cash: new `expected_minor` (re-rounded); online: partial refund requested | – | Refund liability for the difference (online) | Same tx (remove-and-continue) or amendment `PENDING` (ask first) | Amendment `respond_by` sweeper → cancel or continue per rule |
| 12 | Courier accepts offer | Courier (eligible) | Offer `PENDING`, `expires_at > now()`, delivery `SEARCHING`, order not terminal, courier row locked for the cash-exposure check, no active delivery | – | – | → `ASSIGNED`; courier payout snapshotted | – | Same tx; `delivery.assigned` | Losers get `409` |
| 13 | Pickup | Assigned courier | Delivery `AT_STORE`, order `READY` | → `COMMITTED` (movement `SALE`) | – | → `PICKED_UP` | – | Same tx | Idempotent by key |
| 14 | Delivered (cash) | Assigned courier (PIN if required) | Delivery `EN_ROUTE`; collection recorded in the same request | – | → `COLLECTED` (+ discrepancy if not exact) | → `DELIVERED` | Custody posting per delivery mode (payments doc §4) | Same tx; order → `COMPLETED` | Idempotent by key; resync via `expectedStatus` |
| 15 | Delivered (online) | Assigned courier with PIN | Delivery `EN_ROUTE` | – | – | → `DELIVERED` | Dr customer prepayments, Cr merchant payable / revenue | Same tx; order → `COMPLETED` | – |
| 16 | Delivery incident | Assigned courier, support | Delivery `PICKED_UP`/`EN_ROUTE` | – | Cash `NOT_COLLECTED` | → `FAILED`; incident `OPEN` | – | Same tx | – |
| 17 | Incident resolved | Support with permission | Incident `OPEN` | `WRITTEN_OFF` or explicit release after confirmed return | Online refund per policy | `RETURNED` only on confirmed return | Compensation and loss postings per approved policy | Same tx; order → `FULFILLMENT_FAILED` | – |
| 18 | Settlement period close | Job | Period not yet closed (unique per party+period) | – | – | – | Settlement `DRAFT` from ledger balances | Job | Re-run produces the same draft or none |
| 19 | Payout | Preparer, then a different approver | Settlement `APPROVED`; payout `PREPARED` → `APPROVED` by a different user | – | – | – | Dr payable, Cr bank/provider clearing on `SUCCEEDED` | Same tx per step; provider call from outbox | `UNKNOWN` → reconciliation; retries are new payout rows |

## 8. Cancellation matrix (D-007, approved)

No customer cancellation fees in the MVP.

| Order state | Customer | Merchant | Support | Admin | System |
|---|---|---|---|---|---|
| `AWAITING_PAYMENT` | ✅ free | – | ✅ | ✅ | ✅ payment window |
| `PLACED` | ✅ free | ✅ as **reject** with reason | ✅ | ✅ | ✅ acceptance timeout |
| `ACCEPTED` / `PREPARING` | request via support | request via support | ✅ within permission, reason | ✅ | – |
| `READY`, not picked up | request via support | request via support | ✅ authorised intervention | ✅ | – |
| After pickup | delivery incident workflow | delivery incident workflow | incident workflow | incident workflow | – |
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
| Grocery item partially unavailable | Row 11 (D-015) |
| Slow preparation | Admin alert at prep ETA + threshold. No automatic cancellation. |
| Unverified phone or cash limits exceeded | `403 PHONE_NOT_VERIFIED` / `422 CASH_ORDER_LIMIT` (D-021) |
# Pending ASK_ME amendments (T-ORDER-008)

A merchant's unavailable-item report on a PLACED cash order with `ASK_ME` creates a PENDING proposal. The merchant cannot accept while it is pending. The customer's approval rechecks the remaining quantity and minimum, then records an approved revision and updates inventory and the expected cash amount atomically. Decline cancels the order. The response deadline uses the database clock and cannot outlive the D-006 acceptance deadline. The worker expires proposals with the configured market action; ordinary order expiry expires the proposal in the same transaction. All competing actions lock the order row first.
