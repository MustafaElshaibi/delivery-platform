# Session 59 (2026-12-25): orders for a later time, the merchant portal and admin console (T-ORDER-011 step 3)

Branch `claude/t-order-011-scheduled-consoles`. `TASKS.md`, `PROGRESS.md` and `CHANGELOG.md` were left to the parent session. No migration. The feature stays off by default.

## Built

**Server (additive).**

- A customer's cancellation of an accepted later order writes an in-app `ORDER_CANCELLED_BY_CUSTOMER` notification (app `MERCHANT_WEB`) for each member who handles that store's orders, through the existing outbox consumer (D-134). No push, SMS or new provider.
- `GET /merchant/orders/cancelled-alerts` (unread ones, access checked when read) and `GET /merchant/orders/to-start` (accepted later orders due within 15 minutes or past). Dismissing marks the notification read.

**Merchant portal.**

- Branch page: an "Orders for later" card with the reason when it is unavailable, the market's values, and the switch, shortest notice and orders per window for the owner and managers.
- Order board and panel: "For later" with day, date and window, "Start by", an "Upcoming" list for accepted orders that cannot be started yet, and no "Start preparing" before the cancellation deadline, with the time.
- The alert on every page also lists orders to start (D-116) and cancelled later orders (D-134). One repeating sound serves unanswered and due orders; a cancellation sounds once.
- Before a closure or a pause: the affected later orders, with "nothing is cancelled by itself" and a support link. With none, saving is as before.

**Admin console.**

- Store types: "Orders for later" per market where the type is offered.
- Policies: `order.scheduled` already had Arabic and English texts; checked on screen.
- Merchant page: a branch's later-order settings, read only.
- Orders: a "Later orders only" filter, the window in the list and the order page (with the cancellation deadline), and "Later orders needing attention" (hidden while empty).

## Choices

- Dismissing is per member. "View order" also dismisses that member's alert.
- Times come from the window's local fields, or are formatted in the window's time zone. "May the store start" uses the web server's clock; the API still decides.
- The "Courier search starts soon" badge is not shown on a later order: it would mislead days ahead.
- Only a customer's cancellation alerts the store (D-140, open).

## Checks

| Check | Result |
|---|---|
| `lint`, `format:check`, `rules:check` (against `origin/main`) | pass |
| Typecheck of the API, API client and both consoles (inner `tsc` commands) | pass |
| API unit | 117 suites passed, 1 skipped; 917 tests passed, 3 skipped |
| API e2e | 18 passed |
| API integration, full run | 120 suites passed, 1 skipped; 1886 tests passed, 2 skipped |
| `db:drift` | schema matches the migrations |
| `openapi:export` | no diff |
| `openapi:lint` | valid, 6 warnings; docs coverage check passed |
| merchant-web / admin-web unit | 82 / 157 passed |
| merchant-web Playwright, whole suite | 18 passed |
| admin-web Playwright, whole suite | 45 passed |
| Builds of the API and both consoles | pass |

Screenshots of the new screens were looked at in Arabic and English at 1280 and 390 px. Fixed from them: the store phone was pushed off the attention table; an admin checkbox inside the market row broke two older journeys and is now its own group.

## Not verified

- `mobile:generate`, `mobile:analyze` and `mobile:test`: not run, there is no Flutter or Dart in this container. The API contract changed (two merchant routes), so the generated Dart client was not rebuilt.
- The portal's browser journey runs no worker: it writes the cancellation notification itself. The real path (outbox, worker, notification, read, dismiss) is covered by the integration tests.
- No screen reader was used, the alert sound was checked only through the existing stand-in audio object, and no real phone was used.
- No load test of the two new reads on a large `orders` table.

## Deploy

API and worker first, then the two web consoles. No migration and no new setting. An old worker during a rolling deploy writes no cancellation alert for events it handles.
