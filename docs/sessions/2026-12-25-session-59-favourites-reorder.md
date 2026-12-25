# Session 59 (2026-12-25): favourite stores and order again (T-MOBILE-011)

No order, payment or pricing rule changed.

## What changed

- **Favourites (API):** `GET /me/favourite-stores`, `GET /me/favourite-stores/ids`, `PUT` and `DELETE /me/favourite-stores/:storeId`. Adding or removing twice is harmless; at most 100. The list applies the same visibility and delivery-area rules as the store list. In a module of its own (`FavouriteStoresModule`), so `CustomersModule` does not depend on merchants.
- **Order again (API):** `POST /orders/:orderId/reorder`. It prices each line of the customer's finished order through the catalog at today's prices, reduces quantities to tracked stock, reports what was left out or reduced and why, reports price changes, and fills the cart through `CartService`. A filled cart is replaced only with `replaceCart`.
- **Catalog:** `priceLines` now raises `CatalogLineRefusal` with a typed reason (same codes and messages). An option that no longer exists is checked before the group limits, so it is reported as gone.
- **Customer app:** heart on the store screen, favourites screen (from home and account), "Order again" on a finished order with a report of changes. Arabic and English.
- **Migration:** `20270208100000_favourite_stores` (new table only).
- **Tests adjusted:** two existing sign-out widget tests scroll to the button first, because the account list grew. The authorization matrix lists the five new routes.

## Choices to confirm

In [open-decisions.md](../open-decisions.md), "Raised while building favourites and order again".

## Checks

Run locally on 2026-12-25; no CI run.

- `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm rules:check`, `pnpm build`: pass.
- `pnpm test:unit`: 825 passed, 3 skipped. `pnpm test:e2e`: 18 passed.
- `pnpm test:integration`: after the review fixes, the whole suite from the start on a fresh test database with storage running: 113 suites passed, 1 skipped (`push-live`); 1780 tests passed, 2 skipped. An earlier run had 156 failures (storage not started, new routes missing from the authorization matrix).
- `db:drift`: schema matches the migrations. `openapi:export` leaves no diff; `openapi:lint` passes.
- `mobile:generate`, mobile format check, analyze (clean), tests: mobile-core 77, customer 326, courier 165 passed.

## Not verified

- The new screens were not seen on a phone (widget tests and rendered screenshots only).
- The `pnpm mobile:integration` journeys passed (Linux desktop, not a device), but none of them opens favourites or order again.
- The web console tests were not run; no web console changed.
