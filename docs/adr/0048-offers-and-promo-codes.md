# ADR-0048: Offers and promo codes

- **Status:** Accepted (D-071), T-PROMO-001. The postings stay development rules until the accountant confirms them (D-055, T-REQ-005).
- **Date:** 2026-12-23

## Context

Quotes, orders, revisions and the ledger rules already carry a merchant discount (Dm) and a platform discount (Dp), always 0 so far. D-071 decides who pays: the store for its own offers, the platform for its codes, never both on one order; commission after a store offer and before a platform code.

## Decision

### The money

- **No new ledger account or posting rule.** Dm lowers the commission base B = S0 − Dm, so the store receives less and commission is taken on less. Dp is `expense_platform_discount`; the store's entitlement and B do not change. The rules `cash.delivery_collected.*`, `online.order_completed.*` and `refund.liability.completed` take these inputs already and refuse totals that do not add up.
- **One discount per order.** `Dm = 0 or Dp = 0`, enforced by a CHECK on quotes, orders, revisions and amendments.
- **The larger one wins.** Offers apply by themselves; among the offers of a store the largest amount is taken (tie: lowest id). With a code, the code replaces the offer only when it is worth more; otherwise the offer stays and the quote says why.
- **Amounts.** Percentage in basis points with an optional ceiling, or a fixed amount, of the eligible lines (whole store, or chosen products for a store offer). Exact integers, half-up once on the eligible sum, capped at that sum. Delivery fees are not discounted in this version.
- **Shares per line.** The discount is split over the eligible lines by largest remainder (the method of `payments-and-settlements.md` §4) and stored on every order line. When items are removed before acceptance (D-015) a line keeps `ceil(share × kept ÷ ordered)`; the conditions (minimum value, period) are not checked again, because the customer did not cause it. So the confirmed total never rises. The commission is computed again on the new base.
- A discount never makes the payable amount zero: such an order gets no discount and the quote says so. The minimum order looks at the items before discounts, as today.

### Promotions

- New module `promotions` owns `promotions`, `promotion_products` and `promotion_redemptions`. `pricing` asks it for the best discount; `ordering` reserves and releases through its public service. It imports neither of them.
- `funded_by` is MERCHANT (an offer, no code) or PLATFORM (always a code). Money terms, scope, start and code **never change after activation**: end the promotion and make a new one. Allowed later: pause, resume, end, and raise the budget.
- A platform code always has a budget, an end and a limit per customer. A store offer always has an end; its budget is optional.
- Extra conditions: minimum items value, first order only (no earlier order that was not cancelled, rejected or expired), chosen stores or store types of the market.
- Codes are stored in upper case, unique among the unfinished promotions of a market, 4 to 20 letters and digits.

### The budget holds under concurrency

- Creating an order locks the promotion row (after stock, always last), checks state, period, customer limit and `reserved + spent + amount ≤ budget`, then writes one redemption per order (unique). A CHECK repeats the budget rule. A code whose remaining budget is smaller than the discount is refused; the discount is never cut.
- Redemption: `RESERVED` at order creation → `SPENT` when the order completes, or `RELEASED` when it ends without completing. All in the transaction of the order change. A revision lowers the reserved amount. RELEASED gives back budget and the customer's use. A later refund gives back neither.
- The quote shows the discount and reserves nothing. At order time a promotion that ended, was paused or ran out gives the existing `QUOTE_CHANGED` answer with a fresh quote.

### Who may do what

- Store offers: a merchant capability of owners and managers, own stores only, within the policy `promotions.limits` (highest percentage, longest period) of the market. Not configured means no offers.
- Platform codes: new permission `promotions.manage` (OPS_ADMIN, SUPER_ADMIN) to draft, pause and end; activating or raising a budget needs `promotions.approve` (FINANCE, SUPER_ADMIN), a recent sign-in proof and a reason. Up to the policy's own-approval amount one person may do both; above it, two people. The policy also sets the highest budget of one code. Not configured means no code can be activated.
- A raise whose new budget is above the own-approval amount is refused in every state (422 `PROMOTION_RAISE_NEEDS_NEW_CODE`), so that nobody takes a code beyond that amount alone after it was drafted or approved. A larger campaign is a new code that two people approve.
- Staff with `promotions.manage` can stop a store offer: pause it or end it, with a reason. They never activate, resume or raise one. A merchant cannot resume an offer staff paused (409 `PROMOTION_PAUSED_BY_STAFF`) but can end it. Lifting the pause (`release`) leaves the offer paused; the store resumes it when it chooses.
- A branch holds at most 30 unfinished (draft, active or paused, not past their end) offers, because every quote reads them.
- Everything is audited. No amount, budget or percentage is in the code.

### Refunds

A refund after completion of a discounted line proposes the line's share: the customer gets back what they paid for it, and Dp is reversed for a platform code (example P9). Staff still decide who bears it (D-032).

## Consequences

- A store offer has no ledger entry (it only lowers the commission base), so statements, which are built from the ledger, do not show it. The merchant sees it on each order and, with the screens slice, as a total per offer (reserved and spent). The finance report shows the platform's discount expense.
- Not in this version: free delivery, offers paid by both sides, "buy one get one", automatic platform discounts without a code, points. A customer wallet stays excluded.
- Several accounts of one person can each use a code. A verified phone is required to order; the budget is the hard limit.
- With its own courier and cash, a store with invented customers could have collected the platform's discount. Closed by D-074b (T-PROMO-002): a platform code is refused at a store whose delivery mode is not `PLATFORM_ONLY` (`PROMO_CODE_STORE_COURIER`), at quote and at order creation. Orders placed earlier keep their discount. The store's own offers are not affected.
- One person holding both permissions can make several codes each under the own-approval amount. Every one is audited.
- A store may end an offer staff paused and make the same one again. Staff suspend a store that keeps doing it.
- The customer app has no screen to accept or decline a changed order, so none shows the new discount before the customer accepts (the API gives it; T-ORDER-013).
