# ADR-0019: Staff order cancellation and the order monitor

- **Status:** Accepted (session 26, T-ORDER-005, T-WEB-003)
- **Decision sources:**
  - D-007 (approved with conditions): after acceptance, authorised support or admin staff cancel `ACCEPTED`, `PREPARING` and `READY` orders before pickup. Every cancellation records actor, reason, previous state, inventory disposition, payment consequence, courier and merchant compensation and financial responsibility. No compensation rates are approved.
  - D-010: prepared goods never return to stock automatically.
  - D-023: exceptional access to customer data is permission-gated and audited.
  - Cross-domain matrix row 10 (`order-lifecycle.md` §7).

## Context

Only customers (before acceptance), merchants (reject), and the system (expiry) could end an order. After the store accepted, nobody could cancel an order, and support had no way to find one.

## Decision

1. **Permissions** (reversible engineering choice, recorded in `open-decisions.md`):
   - `orders.read` for Operations, Finance and Support;
   - `orders.cancel` for Operations and Support;
   - SUPER_ADMIN has both, as for every staff permission.
   - The actor is `ADMIN` for SUPER_ADMIN and OPS_ADMIN, and `SUPPORT` otherwise.
   - Step-up authentication for sensitive changes (T-AUTH-020) is not built yet.
2. **One transaction** behind `POST /admin/orders/:id/cancel` (Idempotency-Key, `expectedStatus`), in lock order order → delivery:
   - The order moves to `CANCELLED` through `OrderLifecycle` (row lock, state machine, database guard).
   - The delivery is cancelled by `DeliveryService.cancelForOrder`:
     - pending offers are withdrawn;
     - an active assignment ends as `CANCELLED`;
     - a live delivery PIN is superseded;
     - courier and assignment are cleared on the delivery (`deliveries_courier_check`);
     - a history row and the `delivery.cancelled` outbox event are written.
     After pickup the request is refused with `409 DELIVERY_ALREADY_PICKED_UP` and nothing changes: the failed-delivery workflow applies.
   - **Stock** is an explicit, required choice once the store accepted:
     - `RELEASE` puts the goods back on sale;
     - `WRITE_OFF` removes prepared, spoiled or damaged goods.
     Before acceptance only `RELEASE` is allowed (also a database CHECK).
   - **Cash:** the obligation is voided. **Online** (since S6, [ADR-0036](0036-payment-aggregate-and-lifecycle.md) §6): an unpaid obligation is voided; captured money gets the automatic refund in the same transaction. The record holds `ONLINE_VOIDED`, `ONLINE_REFUND_REQUESTED` or `ONLINE_PENDING_RECONCILIATION` (an unresolved attempt, or a closing refund that could not be created).
   - **Record:** a row in the new `order_cancellations` table (owner: ordering) holds:
     - the previous state, actor, reason code and note;
     - the inventory disposition and the payment consequence;
     - the delivery status and courier at that moment;
     - the responsible party (`UNDETERMINED` unless staff set it);
     - `compensation_review = true` and no amount.
     The runtime role cannot update or delete these rows.
   - **Audit:** `order.cancelled_by_staff`.
3. **Reason codes:** `CUSTOMER_ASKED_SUPPORT`, `STORE_CANNOT_FULFIL`, `NO_COURIER_AVAILABLE`, `DUPLICATE_ORDER`, `SUSPECTED_FRAUD` and `OTHER`, always with a note. `CUSTOMER_REQUEST` stays the customer's own code, so the customer is still notified of a staff cancellation (ADR-0015).
4. **Who hears of it:**
   - The branch board and the customer get `order.cancelled` live.
   - The courier who held the delivery gets `delivery.status_changed` (status `CANCELLED`) and a `DELIVERY_CANCELLED` notification in the courier app.
   - Dispatch skips the delivery, because it only acts on `PENDING` and `SEARCHING`.
5. **The order monitor:**
   - `GET /admin/orders`:
     - newest first, 50 a page, with a keyset cursor;
     - filters: status, branch, market;
     - `q` finds an order by the end of its id (the console's `#44CD3D` reference) or by the customer's normalised phone;
     - rows carry no contact details.
   - `GET /admin/orders/:id`:
     - the order with the customer contact, history, delivery summary and cancellation record;
     - `canCancel` and `inventoryChoiceNeeded` hints for the console;
     - every view is audited (`order.viewed`).

## Consequences

- Support can find an order and cancel it before pickup, and the stock, cash, delivery and courier end in a consistent state. A cancellation racing a pickup has exactly one winner, because both lock the order row first (tested).
- The reference search scans order ids, bounded by its limit. That is enough for the pilot; an indexed reference column would replace it at scale.
- Compensation and financial responsibility are recorded as "to review", never decided automatically. Amounts wait for an approved compensation policy (D-007).
- Not built:
  - reassignment after pickup with custody transfer (T-DELIVERY-007);
  - step-up authentication (T-AUTH-020).
