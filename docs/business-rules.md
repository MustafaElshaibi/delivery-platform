# Business rules and invariants

> Only rules marked **APPROVED** may be implemented as fixed behaviour. **PROPOSED** rules wait for the referenced decision. **PLAN** rules are stated directly in the approved plan and are therefore approved.

## Platform-wide

| ID | Rule | Status |
|---|---|---|
| BR-GEN-01 | PostgreSQL is the source of truth for orders, prices, inventory and payments. WebSocket, push and Redis only notify. | PLAN §1 |
| BR-GEN-02 | No client may decide the final price, payment success, delivery assignment, role or state transition | PLAN §1, §4.4 |
| BR-GEN-03 | Cities, service areas, fees, commissions and minimum order values are configuration data, never code constants | PLAN §2.3 |
| BR-GEN-04 | Every sensitive admin, financial or role action is written to the append-only audit log | PLAN §8.11, §20.5 (log **[Implemented]**) |
| BR-GEN-05 | Money is never stored or computed as floating point. Every amount carries a currency. | PLAN §9.3 (representation: D-003) |
| BR-GEN-06 | Financial records are never silently edited. Corrections are reversing or adjusting entries. | PLAN §8.9, §14.4 |

## Stores and catalog

| ID | Rule | Status |
|---|---|---|
| BR-STORE-01 | A store is orderable only when it is `ACTIVE`, open now (hours and closures, `Asia/Aden`), not paused, and its service area contains the delivery address | PLAN §8.2, §8.3 |
| BR-STORE-02 | Store status values: active, temporarily paused, closed, administratively suspended | PLAN §8.2 |
| BR-STORE-03 | Open status is re-checked inside the order-creation transaction | PROPOSED (TR review) |
| BR-CAT-01 | Products referenced by orders are never hard-deleted. They are archived instead. | PLAN §9.3 |
| BR-CAT-02 | Option-group min/max selection rules are enforced on the server | PROPOSED |

## Cart, pricing and orders

| ID | Rule | Status |
|---|---|---|
| BR-ORD-01 | A cart holds items from exactly one store | PLAN §8.5 |
| BR-ORD-02 | Prices are recomputed on the server at checkout. Client totals are ignored. | PLAN §8.5, §11.3 |
| BR-ORD-03 | Order items snapshot name, unit price, quantity, options with their prices, discounts, fees and line total. Later catalog changes never alter past orders. | PLAN §9.3 |
| BR-ORD-04 | The delivery address and contact details are snapshotted on the order | PROPOSED (TR-A11) |
| BR-ORD-05 | Only the transitions allowed by the state machine are possible. Every transition records actor, time and reason. | PLAN §8.6, §10.1 (states: D-005) |
| BR-ORD-06 | Repeating a creation request with the same `Idempotency-Key` never creates a second order | PLAN §11.3, §21.2 |
| BR-ORD-07 | If the quoted total changes, the customer must confirm again | PROPOSED (D-016) |
| BR-ORD-08 | A store cannot accept an order whose prepaid payment is unconfirmed | PLAN §10.1 |
| BR-ORD-09 | Cancellation rights per state and actor | PROPOSED (D-007) |
| BR-ORD-10 | Orders not accepted within the configured window expire | PROPOSED (D-006) |

## Inventory

| ID | Rule | Status |
|---|---|---|
| BR-INV-01 | The last unit can never be sold twice: atomic conditional update or lock | PLAN §8.4, §14.3 |
| BR-INV-02 | Every stock change is recorded as a movement with a reason | PLAN §8.4 |
| BR-INV-03 | Stores without real counts use an availability-only mode, not fake numbers | PLAN §8.4 |
| BR-INV-04 | Reservation timing, conversion and release rules | PROPOSED (D-010) |

## Delivery

| ID | Rule | Status |
|---|---|---|
| BR-DLV-01 | An offer can be accepted by at most one courier, and never after it expires | PLAN §5.1, §11.3 |
| BR-DLV-02 | Couriers see delivery details only after assignment | PLAN §5.1 |
| BR-DLV-03 | Every offer, acceptance, cancellation and reassignment is kept in history | PLAN §8.7, §10.2 |
| BR-DLV-04 | Only the assigned courier may update the delivery and send its location | PLAN §16.3 |
| BR-DLV-05 | The customer cannot see the courier's location after delivery | PLAN §16.3 |
| BR-DLV-06 | Platform couriers and store couriers are separated through membership | PLAN §24 P6 (model: D-014) |
| BR-DLV-07 | Delivery failure handling | PROPOSED (D-009) |

## Payments and settlement

| ID | Rule | Status |
|---|---|---|
| BR-PAY-01 | Payment success comes only from a verified webhook or an authoritative provider query. A browser success page is never trusted. | PLAN §15.2 |
| BR-PAY-02 | A webhook event is processed at most once. Late events never regress the state. | PLAN §15.2, §21.2 |
| BR-PAY-03 | The platform never stores card numbers or CVV | PLAN §15.2 |
| BR-PAY-04 | Refunds are separate records with a reason, an actor and an audit entry. The refund total never exceeds the amount captured. | PLAN §15.2 |
| BR-CASH-01 | For each cash order, record who collects, the expected amount, the collected amount and any discrepancy | PLAN §15.3 |
| BR-CASH-02 | Cash records change only with an audit trail | PLAN §15.3 |
| BR-FIN-01 | Platform commission is not considered settled merely because an order completed | PLAN §10.4 |
| BR-FIN-02 | Commission base, fee ownership, discount funding and courier pay | PROPOSED (D-011) |
| BR-FIN-03 | Cash custody model | PROPOSED (D-012) |
