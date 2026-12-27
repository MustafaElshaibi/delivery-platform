# Session 66: sales page for merchants

2026-12-27, T-MERCHANT-011. The owner asked why neither console has business figures and approved building them, the merchant portal first (D-073b).

## Built

- `GET /merchant/stores/:storeId/sales` (`ordering/application/store-sales.ts`), read only, for owners and managers (`sales.view`).
- The **Sales** tab of a branch, in Arabic and English. Charts are plain CSS (`column-chart.tsx`), no new package.
- Index `orders(store_id, placed_at)`.

## What a figure means

- An order belongs to the day it was placed, on the branch's clock, so the outcomes add up to all orders.
- A sale is the goods of a delivered order as finally agreed, after the store's own offers. Delivery fees, commission and later refunds are not in it, and the page says so.
- The period before stops at the same time of day.
- Only the store's own rejection reasons are shown. A cancellation by support can carry a reason such as suspected fraud, so other reasons stay out.

## Found in the consoles

Compared every admin and merchant route with the console code. Five admin functions have no screen (T-WEB-021). Staff have no business figures (T-WEB-020).

## Checks

On the code before `main` was merged in (the merge brought only monitoring files and notes, and its own unit test was run again):

- Lint, format, types, rules, docs coverage, OpenAPI lint and export, schema drift: clean.
- API: 928 unit (3 skipped), 18 e2e, 1,909 integration (2 skipped).
- Merchant portal: 85 unit, 18 browser journeys. Admin console: 159 unit; its browser journeys were not run, as nothing it uses changed.
- Mobile: both apps analyse clean with the regenerated client; customer 429 tests, courier 204 tests.

## Not checked

- A real, large database. With 40,000 made-up orders in one branch (180 days, one table of that size) the service answered in 0.5 s for 30 days and 1.3 to 1.7 s for 90 days, on a machine busy with other tests.
- Safari and Firefox, a real phone.
- Figures for all branches of a merchant together: each branch has its own page.
