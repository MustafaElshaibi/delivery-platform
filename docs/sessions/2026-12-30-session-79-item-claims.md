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

## Checked

On `abfac71`, after merging `claude/nice-heisenberg-o21y4s` with T-SETTLEMENT-008 (abc55d6):

- Lint, format, types, plan rules, `db:drift`, build: pass. `openapi.json` exported with no diff; `openapi:lint` and docs coverage pass.
- Unit: 1012 passed, 3 skipped. API end to end: 18 passed. Integration: 2085 passed, 2 skipped (one suite skipped).
- Admin: 207 unit tests, 58 browser journeys. Merchant: 85 unit tests, 20 browser journeys. Both on production builds, on a reset test database.
- Mobile: analyze and format clean; mobile-core 126, customer 468, courier 218 tests passed.
- CI did not run.

Before that merge (base at aa20f12) the same gate passed: unit 994 passed, 3 skipped; integration 2065 passed, 2 skipped; browser journeys 57 and 20.

Run integration files with `--maxWorkers=1`, as `pnpm test:integration` does: in parallel they share one database, and `cash-answers` (which compares every ledger transaction in it) then fails.

## Still open

- A check on a real phone, including the iOS camera and photo permission texts.
- The goodwill amount (the owner's). No maximum claim amount is set beyond what was paid.
- The courier's second trip for a replacement: no courier pay and no ledger entry.
- The accountant's confirmation of the two posting rules.

## After review

- The admin card offered **Propose** for every offered replacement; it now follows the server's `readyToPropose`, which covers a lapsed offer (tests).
- Merchant console, phone width: the open tab could stay off screen when it needs a permission (it appears after the branch loads). Fixed.
- Browser journeys added. Admin (`claims.spec.ts`): store at fault with two people up to the waiting refund; replacement leaves nothing to propose. The store answers there through the API. Merchant: the store answers and sees the decision; it sends the item, and a proposal is then refused. CI runs each console by itself, so no journey drives both.
- Admin and merchant claim screens looked at in Arabic and English at 1366 and 390 pixels: no sideways overflow; the tab fault above was the one thing to fix.

## With office cash records (T-SETTLEMENT-008)

- A claim refund handed over in cash is confirmed only if the office holds that much (`OFFICE_CASH_INSUFFICIENT`); claim, refund and disbursement stay as they were and can be confirmed later.
- An approved, unpaid claim counts as money owed in the company transfer limit.
- Both covered in `item-claims.int-spec.ts`.

## Deploy

Migration first, then API and worker, then the consoles and apps. Nothing changes for users until the policy is switched on.
