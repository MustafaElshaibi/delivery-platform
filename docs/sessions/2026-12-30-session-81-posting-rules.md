# Session 81 (2026-12-30): posting rules per business event (T-SETTLEMENT-002)

**Every posting rule is still a development rule; no accountant has approved them.**

## Built

- Production posting gate (D-055). Each rule declares `productionGate`; 33 are `ALWAYS_POSTS`, 17
  `NEEDS_APPROVAL` (pinned in `gate.spec.ts`). In production an unapproved `NEEDS_APPROVAL` posting
  answers `422 POSTING_RULE_NOT_APPROVED` and rolls back its business change; replays pass. Market
  readiness reports `postingRules`. Outside production nothing changes.
- Online orders delivered by the store's courier (D-056): policy `payments.online_store_courier`,
  off by default; completion posts P3m or P3 by who delivered. The delivery fee of such an order
  cannot be refunded from the platform column.
- Provider fee of a mismatched capture booked by P11a is posted once, also when reported late (D-060).
- P12: the registered rule already records the net amount received (D-057). No feed was built.

## Changed behaviour

- A server running with `NODE_ENV=production` (the API image's default, so a staging server too)
  now refuses the `NEEDS_APPROVAL` postings in every market: online order completion, statement
  approval that normalises, adjustments, courier additions (waiting pay at pickup included),
  compensation, refunds after completion, discrepancy resolutions, office loss and employee debt.
  Cash completions, captures, refunds paid out and payouts still post. A new market cannot be
  activated there.

## Cautious choices (not decisions)

1. Cash delivery postings always post: the cash is already collected. Courier pay accrual too, as it
   shares that transaction.
2. Refund liabilities that release captured money always post; a refund after completion waits.
3. The gate covers every market, not only those activated after it (settlement-lifecycle §8.3 as
   first designed).

## Open (questions for the owner)

1. Should an unapproved online completion rule also block online checkout in production? Today the
   capture succeeds and the delivery cannot be completed.
2. Should waiting pay at pickup wait for approval (blocking the pickup), or always post?
3. Should cash completion be refused too, or is the readiness check enough?
4. A store at its debt limit with `REFUSE` still refuses online orders at its own-courier branch,
   although they add nothing to the debt.
5. A capture whose identity does not match records no fee.

## After merging T-PAYMENT-009

Its two new rules need `productionGate: 'NEEDS_APPROVAL'` and an entry in `gate.spec.ts`, or the
type check and that test fail.

## Checks

See the report to the reviewing session for the gate results on the final commit.
