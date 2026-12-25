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

| Check | Result |
|---|---|
| `lint`, `format:check`, `rules:check` | pass |
| Typecheck of the API, API client and both consoles (inner `tsc` commands; nested pnpm scripts fail in this container) | pass |
| API unit | 891 passed, 3 skipped |
| API e2e | 18 passed |
| API integration, full run with PostgreSQL, Redis and object storage | 117 suites passed, 1 skipped; 1837 tests passed, 2 skipped |
| `db:drift`, `openapi:export` (no diff), `openapi:lint` | pass |
| Builds of the API, API client and both consoles | pass |
| merchant-web / admin-web unit | 74 / 152 passed |
| admin-web Playwright | 44 passed |
| merchant-web Playwright | 17 passed. The first run had 1 failure: the alert kept an empty `role="alert"` element that another journey matched. It is now a plain assertive live region; the whole merchant suite was run again |

## Not verified

- `mobile:generate`, `mobile:analyze` and `mobile:test`: not run, there is no Flutter or Dart in this container. No mobile code changed and the apps call none of the new routes, but the generated Dart client was not rebuilt from the new OpenAPI file.
- No screen reader was used, and the alert sound was checked with a stand-in audio object, not heard.
- No screen was reviewed by eye by a person in Arabic or English.
- No load test of the waiting-order queries on a large `orders` table.

## Deploy

Apply the migration first, then the API and the worker, then the two web consoles. An old worker that takes a `remind` job during a rolling deploy runs the expiry check, which does nothing before the deadline; the new sweeper sends the reminder.
