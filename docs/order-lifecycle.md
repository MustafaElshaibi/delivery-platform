# Order lifecycle (order and payment state machines)

> **Status: PROPOSED, pending D-005, D-006 and D-007.** Nothing here is implemented. This is the reviewed version of plan §10.1, §10.3, §10.4 and §10.5, with the fixes from TR-A05 through TR-A08. Order state, delivery state ([`delivery-lifecycle.md`](delivery-lifecycle.md)), payment state and inventory state are kept separate (plan §10).

## Order states (proposed)

```mermaid
stateDiagram-v2
  [*] --> PENDING_PAYMENT: online payment
  [*] --> PENDING_STORE: cash
  PENDING_PAYMENT --> PENDING_STORE: payment.succeeded
  PENDING_PAYMENT --> CANCELLED: payment failed / expired / customer cancels
  PENDING_STORE --> ACCEPTED: merchant accepts
  PENDING_STORE --> REJECTED: merchant rejects (reason)
  PENDING_STORE --> EXPIRED: acceptance timeout (D-006)
  PENDING_STORE --> CANCELLED: customer cancels
  ACCEPTED --> PREPARING: merchant starts
  ACCEPTED --> CANCELLED: admin/support only
  PREPARING --> READY_FOR_PICKUP: merchant marks ready
  PREPARING --> CANCELLED: admin/support only
  READY_FOR_PICKUP --> PICKED_UP: delivery.picked_up (same tx)
  READY_FOR_PICKUP --> CANCELLED: admin only
  PICKED_UP --> DELIVERED: delivery.delivered (same tx)
  PICKED_UP --> DELIVERY_FAILED: delivery.failed (same tx, D-009)
  DELIVERED --> [*]
  REJECTED --> [*]
  EXPIRED --> [*]
  CANCELLED --> [*]
  DELIVERY_FAILED --> [*]
```

Rules:

- Every transition is a conditional update, `UPDATE orders SET status=:to, version=version+1 WHERE id=:id AND status=:from`. If zero rows change, the API returns `409 ORDER_STATE_CONFLICT`.
- Every transition appends to `order_status_history` (actor type, actor ID, from, to, reason code, note, timestamp) and writes an outbox event, both in the same transaction.
- `PICKED_UP`, `DELIVERED` and `DELIVERY_FAILED` can only be caused by the Delivery module, never by a merchant or customer endpoint.
- **Store couriers (D-014).** When the merchant delivers with its own courier, the same delivery transitions apply through the courier app.
- **Self-pickup** is not in the plan's MVP scope and is not modelled.
- `COMPLETED` from plan §10.1 is replaced by `DELIVERED` as the success terminal state. D-005 asks whether a separate "financially closed" flag is wanted. If so, it belongs on the order's settlement status, not on the lifecycle.

## Effects per transition (proposed)

| Transition | Inventory (D-010) | Payment | Delivery | Notifications |
|---|---|---|---|---|
| create (cash) → `PENDING_STORE` | reserve (TRACKED stores) | cash payment record `EXPECTED` | – | store: new order |
| create (online) → `PENDING_PAYMENT` | reserve with TTL equal to the payment window | payment intent | – | – |
| → `ACCEPTED` | keep the reservation | – | create delivery and start dispatch (D-008a) | customer |
| → `REJECTED` / `EXPIRED` / `CANCELLED` before `PREPARING` | release | void, or full automatic refund | cancel delivery, if any | customer, courier |
| → `CANCELLED` after `PREPARING` | merchant records return-to-stock or write-off | refund per matrix | cancel delivery and reassign nothing | all parties |
| → `PICKED_UP` | commit the reservation as a sale movement | – | – | customer |
| → `DELIVERED` | – | cash: collection recorded (D-012) | – | customer, store |
| → `DELIVERY_FAILED` | per D-009: return or write-off | per D-009 | – | admin queue |

## Cancellation matrix (proposed)

This is pending D-007. No cancellation fees in the MVP.

| State | Customer | Merchant | Courier | Support | Admin | System |
|---|---|---|---|---|---|---|
| PENDING_PAYMENT | ✅ free | – | – | ✅ | ✅ | ✅ payment timeout |
| PENDING_STORE | ✅ free | ✅ as **reject** with reason | – | ✅ | ✅ | ✅ expiry |
| ACCEPTED | ❌ must request through support | ❌ must request through support | – | ✅ with reason | ✅ | – |
| PREPARING | ❌ | ❌ | – | ✅ with reason | ✅ | – |
| READY_FOR_PICKUP | ❌ | ❌ | – | ❌ | ✅ | – |
| PICKED_UP onward | ❌ | ❌ | can only report failure | ❌ | ✅ handled as a delivery failure | – |

Every cancellation records a reason code from `order_cancellation_reasons`, the actor, and the financial outcome. Online orders that are cancelled or rejected after payment are refunded in full automatically. Partial refunds are admin actions and are audited.

## Payment states (proposed; Payment aggregate, plan §10.3)

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> REQUIRES_ACTION
  REQUIRES_ACTION --> PENDING
  PENDING --> AUTHORIZED: if provider supports
  PENDING --> PAID
  AUTHORIZED --> PAID
  PENDING --> FAILED
  PENDING --> CANCELLED
  AUTHORIZED --> CANCELLED
  PAID --> PARTIALLY_REFUNDED
  PARTIALLY_REFUNDED --> REFUNDED
  PAID --> REFUNDED
```

- **Cash orders** use a cash payment record: `EXPECTED → COLLECTED` (amount collected, and any discrepancy) or `EXPECTED → NOT_COLLECTED` (order cancelled or failed). See [`payments-and-settlements.md`](payments-and-settlements.md).
- **Monotonic status.** Payment status never moves backwards because of a late webhook. Each event is applied only if it represents a valid forward transition from the current state; any other event is stored in `payment_events` and ignored (plan §21.2 #5).
- **Late success.** If a payment succeeds after its order was cancelled or expired, the payment is refunded automatically and the incident is flagged (TR-A21 / D-007).

## Scenario handling summary

| Scenario | Handling |
|---|---|
| Price changed after it was added to the cart | Quote mismatch returns `409 QUOTE_CHANGED` with a new quote (D-016) |
| Product became unavailable during checkout | Reservation fails with `409 INSUFFICIENT_STOCK` and lists the affected lines |
| Store closed during checkout | Open status is re-checked inside the creation transaction, returning `422 STORE_CLOSED` |
| Duplicate submission | `Idempotency-Key` (ADR-0004) |
| Order expires before acceptance | `EXPIRED` from a delayed job plus a sweeper |
| Store rejects a paid order | Automatic full refund |
| Customer edits or deletes the address | The order uses its address snapshot (TR-A11) |
| Grocery item partially unavailable | D-015 |
| Slow preparation | Prep ETA is shown, and admin gets an alert at ETA + threshold. No automatic cancellation. |
