# Session 81 (2026-12-30): posting rules per business event (T-SETTLEMENT-002)

**Every posting rule is still a development rule; no accountant has approved them.**

## Built

- Production posting gate (D-055). Each rule declares `productionGate`; 35 are `ALWAYS_POSTS`, 18
  `NEEDS_APPROVAL` (pinned in `gate.spec.ts`). In production an unapproved `NEEDS_APPROVAL` posting
  answers `422 POSTING_RULE_NOT_APPROVED` and rolls back its business change; replays pass. Market
  readiness reports `postingRules` and `onlinePaymentRules`. Outside production nothing changes.
- Online orders delivered by the store's courier (D-056): policy `payments.online_store_courier`,
  off by default; completion posts P3m or P3 by who delivered. The delivery fee of such an order
  cannot be refunded from the platform column.
- Provider fee of a mismatched capture booked by P11a is posted once, also when reported late (D-060).
- In production, online payment is not offered or accepted at a branch while a completion rule it
  would need is unapproved (P3 for platform couriers, P3m for the store's, both for store-first).
  Orders already placed are not affected.
- Waiting pay and incident pay are calculated inside a pickup or an incident resolution, so they
  always post. Bonus and adjustment additions moved to a new rule, `courier.addition_accrued.manual`,
  whose approval can wait.
- P12: the registered rule already records the net amount received (D-057). No feed was built.

## Changed behaviour

- A server running with `NODE_ENV=production` (the API image's default, so a staging server too)
  offers no online payment and refuses the `NEEDS_APPROVAL` postings in every market: online order
  completion, statement approval that normalises, adjustments, manual courier additions,
  compensation, refunds after completion, claim decisions, discrepancy resolutions, office loss and
  employee debt.
  Cash completions, pickups, captures, refunds paid out and payouts still post. A new market cannot
  be activated there.

## Cautious choices (not decisions)

1. Cash delivery postings always post: the cash is already collected. Courier pay accrual too, as it
   shares that transaction.
2. Refund liabilities that release captured money always post; a refund after completion waits.
3. The gate covers every market, not only those activated after it (settlement-lifecycle §8.3 as
   first designed).

4. Online payment is withheld at checkout while its completion rule is unapproved, so that money is
   never taken for a delivery that could not be recorded.

## Open (questions for the owner)

1. Should cash completion be refused too, or is the readiness check enough? (It posts today.)
2. A store at its debt limit with `REFUSE` still refuses online orders at its own-courier branch,
   although they add nothing to the debt.
3. A capture whose identity does not match records no fee.
4. An online order placed and paid before its rule lost approval cannot be completed until the rule
   is approved again.

## Merged with T-PAYMENT-009

The two claim rules (`refund.liability.item_claim_store`, `..._platform`) are `NEEDS_APPROVAL` and
count for readiness only where `orders.item_claims` is on. A refused decision leaves the claim
`PROPOSED` and it can be approved later. `ITEM_CLAIM_REFUNDS_PRODUCTION_ENABLED` still refuses on
its own.

## Checks

See the report to the reviewing session for the gate results on the final commit.
