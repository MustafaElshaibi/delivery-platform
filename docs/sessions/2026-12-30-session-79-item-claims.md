# Session 79 (2026-12-30): claims for wrong or missing items (T-PAYMENT-009)

Refund of a wrong or missing item on a delivered cash order, on the owner's development rules (D-173i to D-173l). **No accountant has approved them.** The feature is off until a market's `orders.item_claims` policy switches it on, and creating a refund from a claim is refused in production unless `ITEM_CLAIM_REFUNDS_PRODUCTION_ENABLED` is true.

## Built

- **API:** module `claims`; migration `20270224100000_item_claims`; claim, answers, two-person decision, replacement, courier review; account `expense_customer_refunds`; rules `refund.liability.item_claim_store` and `…_platform` (version 1, DEVELOPMENT). The refund is an ordinary cash refund (reason `ITEM_CLAIM`) paid through the existing two-person disbursement.
- **Screens (Arabic and English):** admin **Finance, Item claims**; merchant claims tab; customer report and status on a delivered cash order; courier answers.
- Store types have `sellsFood`, which picks the claim window.

## Cautious choices, not decided by D-074 or D-173

- Goodwill leaves out the delivery fee and needs an explicit choice; with no limit set it is refused.
- Store at fault with a platform-funded discount: the store keeps the platform's share (it bears the refund less commission).
- A unit claimed once can never be claimed again, whatever the result.
- New store types count as food (the shorter window); `SHOP` and `PHARMACY` do not.
- One replacement offer per claim; an unanswered offer lapses when the time to answer ends.
- Claims already open can still be decided after the market switches the feature off.
- The production refusal applies to decisions that give money; "not proved" can still be recorded.
- Answers are accepted until the claim is decided. A courier review exists only where the platform or its courier was at fault and the courier is the platform's.

## Missing or open

- A replacement's second trip has no courier pay and no ledger entry.
- The goodwill limit, the maximum claim amount and the accounting review are the owner's.

## Checked

- Lint, format, types, plan rules, `db:drift`: pass. `openapi.json` exported with no diff; `openapi:lint` and docs coverage pass. `pnpm build` passes.
- Unit: 989 passed, 3 skipped. API end to end: 18 passed. Integration: 2038 passed, 2 skipped (one suite skipped), then one test was added and `item-claims.int-spec.ts` re-run: 12 passed.
- Admin: 207 unit tests, 54 browser journeys. Merchant: 85 unit tests, 18 browser journeys. Both on production builds.
- Mobile: analyze and format clean; mobile-core 126, customer 468, courier 218 tests passed.
- The first admin browser run used the database the integration suite had filled and failed one unchanged journey (22 passed, 1 failed, 31 not run). On a new empty database the suite passed.

## Not checked

- The new screens were not looked at in a browser or on a device, and have no browser journey. Admin and merchant claim pages are covered by type checks and the build only.
- The iOS camera and photo permission texts are not tried on a device.
- CI did not run.

## Deploy

Migration first, then API and worker, then the consoles and apps. Nothing changes for users until the policy is switched on.
