# Session 80 (2026-12-30): office and courier cash (T-SETTLEMENT-008)

Built to D-173. **The posting rules are development rules; no accountant has approved them.** Every
flow is off by default per market and refused in production.

## Built

- Records, rules and API: `office_cash_records` (migrations `20270225100000`, `20270225110000`),
  `office.*` rules, `/api/v1/admin/office-cash`, permissions `office_cash.record` and
  `office_cash.approve`, policy `accounting.office_cash` (with the market's bank name).
- Missing cash a courier brings before the review (`broughtMinor`; the review covers the rest).
- Screen `/finance/office-cash` in Arabic and English.
- Rules and the transfer limit formula: settlement-lifecycle §13.

## Cautious choices (not decisions)

1. In a market with any flow on, every posting that takes office cash (cash payouts and cash refunds
   too) needs that much cash in the books. With every flow off, nothing changes.
2. A bank count above what was sent is refused. A short count goes to suspense and is reviewed like
   a short office count; the review covers the whole shortage.
3. A count is confirmed only while the books are unchanged.
4. Surplus and extra cash leave only as cash from the office, to a named person with evidence.
5. Extra courier cash needs the courier to hold nothing to hand in.
6. Transfer limit: transfers in never raise the earnings; receivables and suspense are subtracted;
   cash in transit, courier-held cash and provider money do not count.
7. An employee debt is recorded only. A confirmed tip and unclaimed money are not posted.
8. A record with something built on it cannot be reversed first.

## Open

- The bank in Aden is not chosen (the policy's `bankName` holds it once it is).
- The accountant has not confirmed any account or `office.*` rule
  (accounting-review-package, "Office and courier cash").
- Not built: collecting an employee debt, deciding unclaimed money, posting a confirmed tip.
- Obligations the books do not hold yet are outside the transfer limit.
- Not tested in the browser: counts with a surplus, courier cash repayments, extra cash, bank
  charges, reversals and the policy switches (the API tests cover the flows, not their screens).
- The market picker cuts a long market name at phone width (shared component, not changed).

## Checks

On `91be58a` (the last commit that changes code):

- Lint, format, types, plan rules, `db:drift`: pass. `openapi.json` has no diff after export; lint passes (6 warnings).
- Unit: 1000 passed, 3 skipped. API end to end: 18 passed. Integration: 2048 passed, 2 skipped (one suite skipped).
  The order-revisions expiry test did not fail.
- `pnpm build` passes. Admin console: 207 unit tests; browser suite 56 of 56 (production build, fresh test database).

Earlier in the session, on code these paths did not change after: merchant console unit tests 85 and
browser suite 18 of 18; mobile generate (no diff), analyze and tests (Flutter 3.50.1, downloaded for
this run). No new package. CI was not run.

The screen was looked at in Arabic and English at 1280 and 390 pixels. Fixed: the second person's
form opened inside a table cell and widened a phone page by 274 pixels (it is a dialog now); table
columns were a few characters wide on a phone; a shortage review was headed "New record"; two lines
had no space after them.
