# Delivery lifecycle: dispatch, assignment, pickup, delivery, failure, reassignment

> **Status: PROPOSED, pending D-008, D-009, D-012 and D-014.** Not implemented. This reviews plan §8.7, §10.2 and §16, with fixes from TR-A09, TR-A10 and TR-A17.

## Delivery states (proposed)

```mermaid
stateDiagram-v2
  [*] --> UNASSIGNED: order ACCEPTED (D-008a)
  UNASSIGNED --> OFFERING: candidates found
  OFFERING --> ASSIGNED: courier accepts (atomic)
  OFFERING --> UNASSIGNED: offer expired/rejected → next candidate
  OFFERING --> NEEDS_DISPATCHER: N offers / T minutes exhausted
  UNASSIGNED --> NEEDS_DISPATCHER: no candidates
  NEEDS_DISPATCHER --> ASSIGNED: admin manual assignment
  ASSIGNED --> AT_STORE: courier arrived
  ASSIGNED --> UNASSIGNED: courier unassigns / goes offline (before pickup)
  AT_STORE --> PICKED_UP: order READY + courier confirms
  AT_STORE --> UNASSIGNED: courier released (before pickup)
  PICKED_UP --> EN_ROUTE
  EN_ROUTE --> DELIVERED
  PICKED_UP --> FAILED
  EN_ROUTE --> FAILED: customer unreachable etc. (D-009)
  UNASSIGNED --> CANCELLED: order cancelled
  ASSIGNED --> CANCELLED
  AT_STORE --> CANCELLED
```

- **Reassignment.** Plan §10.2 lists `REASSIGNMENT_REQUIRED` as a state. It is modelled as a transition back to `UNASSIGNED` that writes history, since a stored state adds nothing here. Every offer, acceptance and release stays in `delivery_offers` and `delivery_status_history`, so no history is lost.
- **After pickup, only admins can reassign** (the courier's goods are physically in hand). A courier who cancels after pickup must contact support. The admin either reassigns, with the courier handover recorded, or marks the delivery `FAILED`.
- **Order sync.** `PICKED_UP`, `DELIVERED` and `FAILED` update the order in the same transaction (see [`order-lifecycle.md`](order-lifecycle.md)).

## Offers and atomic acceptance

The offer strategy is still pending D-008b.

```sql
-- in one transaction
UPDATE delivery_offers SET status='ACCEPTED', responded_at=now()
 WHERE id=:offerId AND courier_id=:me AND status='PENDING' AND expires_at > now();   -- 0 rows → 409 OFFER_NOT_AVAILABLE
UPDATE deliveries SET status='ASSIGNED', courier_id=:me, version=version+1
 WHERE id=:deliveryId AND status='OFFERING' AND courier_id IS NULL;                 -- 0 rows → rollback, 409 DELIVERY_ALREADY_ASSIGNED
-- partial unique index guarantees at most one ACCEPTED offer per delivery
```

- **Expired offer.** Accepting an expired offer fails the `expires_at > now()` check in the database. The client's clock does not matter.
- **Offer expiry** is triggered by a BullMQ delayed job, with a 30-second database sweeper as the safety net (TR-B05).
- **Eligibility.** A courier is eligible when all of the following hold:
  - the courier is `APPROVED` and `AVAILABLE`;
  - its last location is no older than 2 minutes;
  - it is inside the candidate radius (D-008d);
  - its courier type matches the store's delivery mode (D-014);
  - it has no active delivery (D-008c);
  - its cash-in-hand is below the cap (D-012).

## Courier actions

- **Endpoint shape.** Each action is `POST /courier/deliveries/:id/<action>` with an `Idempotency-Key` header and an `expectedStatus` in the body.
- **Stale state.** If the server state differs from `expectedStatus`, the server returns `409 DELIVERY_STATE_CONFLICT` with the current state. The app then resyncs before trying again (plan §21.2 #10).
- **Location.** Location is accepted only from the assigned courier while the delivery is active, or while the courier is available (plan §16.3).
- **Implausible locations.** Points that imply more than 150 km/h, or that are older than 2 minutes, are stored with a flag but not used for dispatch.
- **Customer visibility.** The customer sees the courier location only between `ASSIGNED` and `DELIVERED`.

## Access to customer data

- Before assignment, a courier sees only the store location, an approximate drop-off area, the fee and the distance.
- After assignment, the courier sees the customer's first name, phone number, address snapshot and notes.
- Access ends 1 hour after the delivery reaches a terminal state (TR-C06, D-023).

## Scenario handling

| Scenario | Handling |
|---|---|
| Two couriers accept the same offer | The conditional updates and partial unique index guarantee exactly one winner. The other gets `409`. |
| A courier accepts an expired offer | `409 OFFER_NOT_AVAILABLE` |
| No courier available | `NEEDS_DISPATCHER`, with an admin alert and customer ETA messaging |
| Courier becomes unavailable after accepting | Before pickup: auto-release after 3 missed heartbeats, then reassign. After pickup: admin intervention. |
| Courier arrives before the order is ready | `AT_STORE` is allowed; pickup is blocked until the order is `READY_FOR_PICKUP` |
| Customer unreachable or delivery fails after pickup | D-009 flow |
| Merchant uses its own couriers | D-014 delivery modes |
| Courier loses connectivity | Actions are idempotent; the app resyncs from REST on reconnect |
| Manual intervention | Admin dispatch endpoints, audited |
