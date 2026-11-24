# Delivery lifecycle: dispatch, assignment, pickup, delivery, failure, reassignment

> **Status: PROPOSED, pending D-008, D-009, D-012 and D-014.** Not implemented. This reviews plan §8.7, §10.2 and §16, with fixes from TR-A09, TR-A10 and TR-A17.

## Delivery states

The delivery state machine (PENDING → SEARCHING → ASSIGNED → AT_STORE → PICKED_UP → DELIVERED, plus FAILED/RETURNED/CANCELLED) and its coupling to orders, payments and inventory are defined in [`order-lifecycle.md`](order-lifecycle.md#2-delivery-owner-delivery). This document covers dispatch mechanics.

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
| No courier available | `SEARCHING (escalated)`, with an admin alert and customer ETA messaging |
| Courier becomes unavailable after accepting | Before pickup: auto-release after 3 missed heartbeats, then reassign. After pickup: admin intervention. |
| Courier arrives before the order is ready | `AT_STORE` is allowed; pickup is blocked until the order is `READY_FOR_PICKUP` |
| Customer unreachable or delivery fails after pickup | D-009 flow |
| Merchant uses its own couriers | D-014 delivery modes |
| Courier loses connectivity | Actions are idempotent; the app resyncs from REST on reconnect |
| Manual intervention | Admin dispatch endpoints, audited |
