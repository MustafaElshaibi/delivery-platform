# Session 61 (2026-12-25): delivery instructions and the fee on store cards (T-ORDER-017, T-PRICING-006)

## What changed

- **Instructions:** checkout has two optional buttons, "Call on arrival" and "Don't ring the bell". Both may be chosen. The order stores codes (`orders.delivery_instructions`), so each reader sees their own language: the assigned courier above the customer's note, the customer on the order page, staff on the admin order page. The database refuses a later change, and a courier offer does not carry them.
- **Fee on cards:** the store list, search and favourites carry `deliveryFeeMinor`, chosen by the same rule selection as the quote, with a fixed number of queries per page. "0" shows "Free delivery"; no matching rule shows nothing. A store page has no delivery point, so it has no fee.
- Merchants asks pricing through a port (`store-delivery-fee-port.ts`), because pricing already depends on merchants.

## To deploy

Migration `20270217100000_delivery_instructions` and the API first, then the console and the apps: the new clients expect the new field. Older apps keep working with the new API.

## Checks

Run locally on 2026-12-25; no CI run.

- Lint, formatting, types, `rules:check`, schema drift, OpenAPI lint and docs coverage: pass.
- API: unit 899 passed, 3 skipped; e2e 18; integration 1,853 passed, 2 skipped (122 files, one process each).
- Web: unit 155 admin and 77 merchant; Playwright 44 admin and 17 merchant.
- Mobile: core 78, customer 370, courier 176. In the full customer run one test of the order journey failed, because the new section moved the fee line below its small screen; the test now scrolls to it, and its file (26) was run again.

## Not verified

- Not seen on a phone: widget tests and rendered screenshots only.
- The mobile journeys (`pnpm mobile:integration`) were not run.
