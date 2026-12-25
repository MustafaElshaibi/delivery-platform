# Session 59 (2026-12-25): unique order number (T-ORDER-015, D-078)

Branch `claude/t-order-015-order-number`, from `claude/lucid-gauss-bn6z9l`. `TASKS.md`, `PROGRESS.md` and `CHANGELOG.md` were left to the parent session (a parallel session is editing them).

## Built

- Migration `20270212100000_order_numbers`: `orders.order_number`, 8 digits from a sequence through a keyed one-to-one scramble, assigned by the column default, unique, immutable; existing orders numbered by the same statement ([ADR-0050](../adr/0050-order-numbers.md)).
- API: `orderNumber` wherever a response shows an order, the receipt, notifications (also ones stored earlier), push, the statement lines CSV; staff order search by number, `#` and Arabic-Indic digits. Other modules read it through `OrderParties`.
- Admin console, merchant portal, customer and courier apps show the server's number; nothing computes a reference from an order id.

## Checks (all on this branch)

| Check | Result |
|---|---|
| `lint`, `format:check`, `typecheck`, `rules:check` | pass |
| API unit | 886 passed, 3 skipped (no Stripe key) |
| API e2e | 18 passed |
| API integration, full run with PostgreSQL, Redis and object storage | 1799 passed, 4 failed, 2 skipped. The 4 failures were exact response shapes without the new field; after updating them their suites passed (65 of 65). The full suite was not run a second time |
| `db:drift`, `openapi:export` (no diff), `openapi:lint` | pass |
| `build` | pass |
| admin-web / merchant-web unit | 149 / 74 passed |
| admin-web / merchant-web Playwright | 42 / 16 passed |
| `mobile:format:check`, `mobile:analyze` | pass |
| `mobile:test` (mobile-core, customer, courier) | 77, 326, 165 passed |
| `mobile:integration` | all four journey sets passed |

## Not verified

- No physical phone; no screen was looked at by eye in Arabic or English.
- The migration was not timed against a large `orders` table. It rewrites the table under an exclusive lock.
- No push, email or SMS reached a real provider.

## Left as they were

- References that are not orders (delivery, courier, statement and staff ids).
- The order filter on the console's refunds page still takes a full order id.
- The customer home card for an order in progress and the apps' new-ticket form showed no reference before and show none now.

## Environment notes

- A fresh checkout needs `apps/admin-web/.env` and `apps/merchant-web/.env` (from their examples) before Playwright; without them `/login` answers 500 and the run times out waiting for the web server.
- `mobile:integration` needed `libgtk-3-dev` and `libsecret-1-dev` installed.
