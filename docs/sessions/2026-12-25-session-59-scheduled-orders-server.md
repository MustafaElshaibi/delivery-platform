# Session 59: orders for a later time, server (T-ORDER-011 step 2)

Branch `claude/t-order-011-scheduled-server`. Rules: D-100 to D-116 ([proposal](../scheduled-orders-proposal.md)). No screens, no new order or delivery state, no money, posting, commission or courier-pay change.

## Built

- Policy `order.scheduled` (per market, off by default), permission per store type and market, and the store's switch, notice and orders per window.
- `GET /checkout/windows`; a window on the quote and the order (immutable snapshot, database guards).
- Placement: cash only, at least one completed order, the no-show block and cash limits, a separate open-order allowance, capacity under a per-store lock.
- Answer deadline and reminder (D-103), courier search time (D-110), no preparing before the cancellation deadline, customer cancellation of an accepted order in one transaction (D-109).
- `SCHEDULED` status, window fields on every party's reads, the store's upcoming and affected lists, the staff `later-attention` list, two customer notifications.

Migrations: `20270218100000_scheduled_orders`, `20270218110000_quote_cancellation_deadline`.

## Current apps with these changes

- Nothing changes while the setting is off.
- The customer app shows the raw word `SCHEDULED` for an accepted later order, offers no cancel button for it, and hides the two new notification types in its in-app list (the push text comes from the server).
- The merchant board goes by order status, so it offers "Start preparing" early; the server refuses with `PREPARATION_TOO_EARLY`.
- A rebuilt app requires the new keys to be present (null for orders for now). The server always sends them. A response stored for an idempotent replay before the deploy lacks them.

## Not covered

- The customer is told "may be late" only when the courier search is escalated (D-133).
- The store gets no notification when a customer cancels an accepted later order (D-134).

## Open questions

D-130 to D-134 in [open decisions](../open-decisions.md).

## Deploy

Run the two migrations before the new API and worker (one adds a value to `DeliveryActorType`). No new environment variable, queue or job. Nothing is offered until a market enables `order.scheduled`, the store type is allowed there and the store switches it on. Keep it off until steps 3 and 4 are released.
