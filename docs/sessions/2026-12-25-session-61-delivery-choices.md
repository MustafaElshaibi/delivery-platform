# Session 61 (2026-12-25): delivery instructions and the fee on store cards (T-ORDER-017, T-PRICING-006)

## What changed

- **Instructions:** checkout has two optional buttons, "Call on arrival" and "Don't ring the bell". Both may be chosen. The order stores codes (`orders.delivery_instructions`), so each reader sees their own language: the assigned courier above the customer's note, the customer on the order page, staff on the admin order page. The database refuses a later change, and a courier offer does not carry them.
- **Fee on cards:** the store list, search and favourites carry `deliveryFeeMinor`, chosen by the same rule selection as the quote, with a fixed number of queries per page. "0" shows "Free delivery"; no matching rule shows nothing. A store page has no delivery point, so it has no fee.
- Merchants asks pricing through a port (`store-delivery-fee-port.ts`), because pricing already depends on merchants.

## To deploy

Migration `20270219100000_delivery_instructions` and the API first, then the console and the apps: the new clients expect the new field. Older apps keep working with the new API.

## Checks

Run locally on 2026-12-25 and 26, after merging the server part of later orders (T-ORDER-011); no CI run.

- Lint, formatting, types, `rules:check`, schema drift, OpenAPI lint and docs coverage: pass.
- API: unit 916 passed, 3 skipped; e2e 18; integration 1,885 passed, 2 skipped, 1 failed (123 files, one process each). The failure was `telemetry.int-spec.ts`: its probe stopped waiting when the job's row was committed, just before the job's span was recorded. The probe now waits for the span; six runs, three at a time, passed.
- Web: unit 155 admin and 77 merchant; Playwright 17 merchant, and the admin order journey with its sign-in. All 44 admin journeys passed before that merge.
- Mobile: core 78 (before the merge), customer 370, courier 176.

Again on 2026-12-26, after merging the later-order screens, with the PostgreSQL 18, Redis and storage images and the settings of the `integration` pipeline:

- Integration 1,891 passed, 2 skipped (123 files, split over two databases); unit 918 passed, 3 skipped; web unit 157 admin and 82 merchant; customer 410, courier 186.
- At checkout the door instructions stand below the choice of time.

## The failing `integration` check

It failed on every finished run of `main` since the account limits (T-SEC-004): the pipelines never got the `ACCOUNT_*` values of `.env.test.example`, so the tests met the production limits and were answered 429. Reproduced with the pipeline's settings, then fixed in the three Woodpecker files that run the API or its tests and in `ci.yml`.

## Not verified

- Not seen on a phone: widget tests and rendered screenshots only.
- The mobile journeys (`pnpm mobile:integration`) were not run.
