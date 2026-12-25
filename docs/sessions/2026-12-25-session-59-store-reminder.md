# Session 59 (2026-12-25): reminder to the store about an unanswered order (T-ORDER-016)

Branch `claude/t-order-016-store-reminder`, from `claude/lucid-gauss-bn6z9l`. `TASKS.md`, `PROGRESS.md` and `CHANGELOG.md` were left to the parent session (other sessions work in parallel).

## Built

- **Reminder, once per order.** When `reminder_at` passes and the order still waits for the store, the worker writes `order_reminders` and the outbox event `order.acceptance_reminder_due` in one transaction under the order's row lock. A delayed job makes it timely; the order sweeper recovers what a stopped worker missed. The notification consumer checks again, then writes an in-app notification for each member who may answer that store's orders. Migration `20270216100000_order_reminders`.
- **Merchant portal.** An alert on every page with the order number, store and time left, a sound that repeats, and a note with a button when the browser blocks sound. It polls, so it works without the live connection. Arabic and English.
- **Order board.** Every waiting order comes first, by the earliest deadline, so newer orders never push one off.
- **Admin console.** A card on the Orders page lists waiting orders, overdue reminders first. New route `GET /admin/orders/awaiting-answer` (`orders.read`); the store phone needs `merchants.manage`.
- **New merchant route** `GET /merchant/orders/waiting`.

## Choices

- An order with a pending amendment (the customer is deciding) gets no reminder and is on neither list (D-120, open).
- Support and Finance see no store phone on the staff list (D-121, open).
- The portal alert appears when the reminder time passes, not when the order arrives; the board's new-order sound is unchanged.
- Members of a suspended merchant are not reminded: they cannot answer.
- Expiry time, order states, cancellation, money and who may accept are unchanged.

## Checks

The gate is still running; results are recorded in a follow-up commit.

## Not verified

The full integration and browser suites had not finished when this was written.

## Deploy

Apply the migration first, then the API and the worker, then the two web consoles. An old worker that takes a `remind` job during a rolling deploy runs the expiry check, which does nothing before the deadline; the new sweeper sends the reminder.
