# Domain state machines and cross-domain consistency

> **Status: PROPOSAL (D-005 revised, D-007), awaiting owner approval. Not implemented.**
> Replaces the session 1 order diagram, which duplicated delivery states inside the order.
> Five domains each own their own state:
>
> - Ordering
> - Delivery
> - Payments
> - Inventory
> - Ledger/Settlement
>
> The customer sees a **computed projection**, not a stored sixth state machine. Dispatch details are in [`delivery-lifecycle.md`](delivery-lifecycle.md), and money flows in [`payments-and-settlements.md`](payments-and-settlements.md).

## Design rules

1. **Each domain changes only its own state.** A cross-domain effect happens in one of two ways:
   - inside the **same transaction**, through the owning module's command service, when the business operation must be atomic;
   - or through an **outbox event**, which is at-least-once and idempotent.
2. **Conditional updates.** Every transition is `UPDATE … SET status=:to, version=version+1 WHERE id=:id AND status=:from`. If zero rows change, the request fails with `409 <DOMAIN>_STATE_CONFLICT`. Every transition appends a history row recording actor, reason and time, and emits an event carrying the new version.
3. **Completion does not wait on money.** A commercially completed order never depends on a later merchant settlement or courier remittance. Those are ledger and settlement concerns.

## 1. Order (owner: ordering)

```mermaid
stateDiagram-v2
  [*] --> AWAITING_PAYMENT: online payment
  [*] --> PLACED: cash
  AWAITING_PAYMENT --> PLACED: payment captured/authorized
  AWAITING_PAYMENT --> CANCELLED: payment failed/expired · customer
  PLACED --> ACCEPTED: merchant
  PLACED --> REJECTED: merchant (reason)
  PLACED --> EXPIRED: acceptance timeout (D-006)
  PLACED --> CANCELLED: customer · support · admin
  ACCEPTED --> PREPARING: merchant
  PREPARING --> READY: merchant
  ACCEPTED --> CANCELLED: support/admin (reason)
  PREPARING --> CANCELLED: support/admin (reason)
  READY --> CANCELLED: admin, only while delivery not picked up
  READY --> COMPLETED: delivery DELIVERED (same tx)
  READY --> FULFILLMENT_FAILED: delivery FAILED after pickup (same tx, D-009)
```

| State | Meaning |
|---|---|
| `AWAITING_PAYMENT` | Online orders only. The store does not see the order yet. |
| `PLACED` | Waiting for the store to accept. The plan called this `PENDING_STORE`. |
| `ACCEPTED`, `PREPARING`, `READY` | Merchant progress |
| `COMPLETED` | Handed to the customer. **Terminal.** |
| `REJECTED`, `EXPIRED`, `CANCELLED`, `FULFILLMENT_FAILED` | Terminal |

Notes:

- The order has **no** `PICKED_UP` or `EN_ROUTE` state. Those belong to Delivery. While goods are in transit the order stays `READY`.
- The plan's `PAYMENT_FAILED` order state is not used. Payment failure belongs to the Payment domain, and the order is `CANCELLED` with reason `PAYMENT_FAILED`.

## 2. Delivery (owner: delivery)

```mermaid
stateDiagram-v2
  [*] --> PENDING: order ACCEPTED (created; waits for dispatch time D-008a)
  PENDING --> SEARCHING: dispatch starts
  SEARCHING --> ASSIGNED: courier accepts offer (atomic)
  ASSIGNED --> SEARCHING: courier released/unresponsive (before pickup)
  ASSIGNED --> AT_STORE: courier arrived
  AT_STORE --> SEARCHING: courier released (before pickup)
  AT_STORE --> PICKED_UP: order READY + courier confirms
  PICKED_UP --> DELIVERED: courier confirms handover (+cash collected if cash)
  PICKED_UP --> FAILED: customer unreachable/refused (D-009)
  FAILED --> RETURNED: goods returned to store (D-009)
  PENDING --> CANCELLED
  SEARCHING --> CANCELLED
  ASSIGNED --> CANCELLED
  AT_STORE --> CANCELLED
```

- **Escalation** is an attribute (`escalated_at`) on `SEARCHING`, not a separate state.
- **No history is lost.** Every offer and every assignment or release stays in `delivery_offers` and `delivery_status_history`.
- **After pickup, only an admin can change the courier.** The handover is recorded.
- **`FAILED → RETURNED`** tracks custody of the goods (and of cash for cash orders). It is pending D-009.

## 3. Payment (owner: payments)

There is one `payments` row per payment attempt. Cash and online payments share the table but use different state sets.

```mermaid
stateDiagram-v2
  state "Cash" as cash {
    [*] --> EXPECTED: order placed
    EXPECTED --> COLLECTED: courier/merchant records collection
    EXPECTED --> VOIDED: order cancelled/rejected/expired before handover
    EXPECTED --> NOT_COLLECTED: delivery failed / customer refused
  }
  state "Online" as online {
    [*] --> PENDING
    PENDING --> REQUIRES_ACTION
    REQUIRES_ACTION --> PENDING
    PENDING --> AUTHORIZED: provider supports auth
    PENDING --> CAPTURED
    AUTHORIZED --> CAPTURED
    PENDING --> FAILED
    PENDING --> EXPIRED
    AUTHORIZED --> VOIDED
  }
```

- **Refunds** are separate `refunds` rows. `refunded_minor` and `PARTIALLY_REFUNDED`/`REFUNDED` are derived from them and never overwrite the capture.
- **Unknown outcome.** When a provider call times out, the payment stays `PENDING` with `needs_reconciliation = true`. The reconciliation job asks the provider for the status. The system never assumes success or failure.
- **Cash collected differs from cash expected.** `COLLECTED` records `collected_minor`. The difference posts as a shortage or an overpayment (see [`payments-and-settlements.md`](payments-and-settlements.md)).

## 4. Inventory reservation (owner: inventory; TRACKED stores only, D-010)

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: order created
  ACTIVE --> COMMITTED: delivery PICKED_UP (stock leaves the store)
  ACTIVE --> RELEASED: order rejected/expired/cancelled before PREPARING
  ACTIVE --> EXPIRED: online payment window elapsed
  ACTIVE --> WRITTEN_OFF: cancelled after PREPARING, merchant chooses write-off
  ACTIVE --> RELEASED: cancelled after PREPARING, merchant chooses return-to-stock
```

Every transition writes an `inventory_movements` row.

## 5. Settlement (owner: ledger)

```mermaid
stateDiagram-v2
  [*] --> DRAFT: period closed, lines computed from ledger
  DRAFT --> VOIDED: recomputed (draft only)
  DRAFT --> APPROVED: finance (four-eyes if D-017b)
  APPROVED --> PAID: payout recorded with reference
  PAID --> [*]
```

- **Corrections** after `APPROVED` are adjustment lines in the next settlement. A posted settlement is never edited.
- **Cash remittance** by couriers is a separate, simpler record: `REMITTANCE_RECORDED → VERIFIED` or `DISCREPANCY`.

## 6. Customer-facing status (computed, not stored)

| Shown to customer | Order | Delivery | Payment |
|---|---|---|---|
| Completing payment | AWAITING_PAYMENT | – | PENDING / REQUIRES_ACTION |
| Waiting for store | PLACED | – | any |
| Being prepared | ACCEPTED, PREPARING | PENDING / SEARCHING / ASSIGNED | – |
| Courier heading to store | ACCEPTED, PREPARING, READY | ASSIGNED / AT_STORE | – |
| Ready, finding courier | READY | SEARCHING | – |
| On the way | READY | PICKED_UP | – |
| Delivered | COMPLETED | DELIVERED | – |
| Cancelled / Rejected / Expired | terminal | – | refund status shown when online |
| Delivery problem | FULFILLMENT_FAILED | FAILED / RETURNED | – |

The API returns `customerStatus` computed on the server from this table. Clients never derive it themselves.

## 7. Cross-domain transition matrix

"Same tx" means one database transaction through the owning module's command service. "Event" means an outbox event, handled at least once and idempotently.

| Trigger | Order | Payment | Inventory | Delivery | Ledger | Mechanism |
|---|---|---|---|---|---|---|
| Customer places cash order | → PLACED | create cash EXPECTED (amount = grand total) | reserve (ACTIVE) | – | – | same tx (+ `order.placed` event) |
| Customer places online order | → AWAITING_PAYMENT | create PENDING | reserve, TTL = payment window | – | – | same tx |
| Payment captured | → PLACED | CAPTURED | keep | – | post customer funds received | same tx on webhook (+ event) |
| Payment failed / expired | → CANCELLED | FAILED / EXPIRED | RELEASED / EXPIRED | – | – | same tx |
| Payment succeeds **after** order cancelled | stays CANCELLED | CAPTURED, then automatic refund | – | – | post capture and refund | same tx, then refund job (event) |
| Merchant accepts | → ACCEPTED | – | – | create PENDING | – | same tx |
| Merchant rejects / order expires | → REJECTED / EXPIRED | cash VOIDED; online refund or void | RELEASED | – | refund postings | same tx (+ refund job) |
| Cancel before PREPARING | → CANCELLED | VOIDED / refund | RELEASED | → CANCELLED if it exists | refund postings | same tx |
| Cancel after PREPARING, before pickup | → CANCELLED | per D-007 | WRITTEN_OFF or RELEASED | → CANCELLED | per D-007 | same tx |
| Courier picks up | stays READY | – | COMMITTED | → PICKED_UP | cash: nothing yet | same tx |
| Courier delivers (cash) | → COMPLETED | COLLECTED (`collected_minor`) | – | → DELIVERED | custody posting per delivery mode | same tx |
| Courier delivers (online) | → COMPLETED | – | – | → DELIVERED | earnings recognition | same tx |
| Delivery fails after pickup | → FULFILLMENT_FAILED | cash NOT_COLLECTED; online per D-007/D-009 | per D-009 | → FAILED | per D-009 | same tx |
| Settlement period closes | – | – | – | – | settlement DRAFT from balances | job |

## Cancellation matrix (proposed, D-007)

No cancellation fees in the MVP.

| State | Customer | Merchant | Support | Admin | System |
|---|---|---|---|---|---|
| AWAITING_PAYMENT | ✅ free | – | ✅ | ✅ | ✅ payment timeout |
| PLACED | ✅ free | ✅ as **reject** with reason | ✅ | ✅ | ✅ acceptance timeout |
| ACCEPTED / PREPARING | request via support | request via support | ✅ with reason | ✅ | – |
| READY, delivery not picked up | ❌ | ❌ | ❌ | ✅ | – |
| After pickup | ❌ | ❌ | ❌ | handled as a delivery failure | – |

Every cancellation records a reason code, the actor and the financial outcome. A cancellation or rejection of an online-paid order refunds in full automatically. A partial refund is a finance action and is audited.

## Scenario handling summary

| Scenario | Handling |
|---|---|
| Price, stock or fees changed after quote | `409 QUOTE_CHANGED` with a new quote (D-016, **approved**) |
| Store closed during checkout | Open status is re-checked inside the creation transaction, giving `422 STORE_CLOSED` |
| Duplicate submission or network retry | `IdempotencyService.execute` (fenced and atomic), plus a unique `(customer_id, idempotency_key)` constraint on `orders` as a second barrier |
| Store rejects a paid order | Automatic full refund |
| Order expires before acceptance | `EXPIRED`, triggered by a delayed job, with a database sweeper as the safety net |
| Customer edits or deletes an address | The order keeps its own address snapshot |
| Grocery item partially unavailable | D-015 |
| Slow preparation | Admin alert at prep ETA + threshold. No automatic cancellation. |
