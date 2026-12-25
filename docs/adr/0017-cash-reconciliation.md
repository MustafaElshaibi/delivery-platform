# ADR-0017: Courier cash reconciliation and four-eyes review of shortages

- **Status:** Accepted (session 24, T-SETTLEMENT-003)
- **Decision sources:**
  - D-012 (approved): discrepancies are held in suspense until reviewed, never automatic courier debt, and remittance is daily by default and configurable.
  - D-017b (approved): the four-eyes separation also applies to sensitive manual ledger corrections.
  - D-013: posting rules need an accountant's review before real money.

## Context

Finance could record cash a courier handed in, and since T-PAY-CASH-003 every delivery, handover and pay accrual is in the books. Three things were missing:

- a way to say "the courier handed in less than they hold";
- a review before such a shortage becomes anything;
- a daily view of who holds cash for too long, next to the books.

## Decision

1. **Closing a courier's cash** (`POST /admin/couriers/:id/cash/close`, `courier_cash.record`) is separate from a partial handover. Several partial handovers a day are normal and are not shortages.
   - Finance enters what it counted. That amount is a handover.
   - Finance also sends the cash in hand it saw. If that changed (a delivery or handover happened since), the close is refused with `409 CASH_CHANGED`, so cash collected after the count is never declared short.
   - Whatever is still held is a **remittance shortage**, and a reason is required.
   - In the books it moves from the courier's cash-in-hand to `cash_remittance_suspense` (Dr suspense, Cr `courier_cash_in_hand`).
2. **One table for all cash differences.** `cash_discrepancies` gains the courier, the market and the currency (backfilled from the payment for older rows), plus the kind `COURIER_REMITTANCE_SHORTAGE`, which has no payment. A CHECK enforces exactly one source.
3. **Cash in hand** = collected − handed in − declared short.
   - **Exposure** for the cash limit adds remittance shortages that are not resolved yet. D-012 counts "unresolved cash custody", so declaring a shortage never frees a courier to carry more cash.
   - The books' cash-in-hand equals cash in hand for everything collected since the books exist.
4. **Four-eyes review** of shortages, whether the courier handed in less or the customer paid less:
   - person A proposes a resolution with a reason;
   - person B approves or rejects it;
   - B ≠ A by **user id**, whatever their roles. The service checks this and so does a database CHECK.

   **What approval posts:**
   - **courier responsible:** Dr `courier_receivable`;
   - **write-off:** Dr `expense_cash_loss`;
   - against Cr the suspense account the shortage sits in.

   Rejecting returns the difference to open.

   **How it stays consistent:**
   - Every step is serialized per courier (the existing `courier-cash:` lock), and each state change is conditional, so two approvals at once settle it once.
   - A trigger makes everything a difference recorded immutable, and RESOLVED final.
   - Approval is refused (`DISCREPANCY_NOT_IN_BOOKS`) when the shortage was never put in suspense, i.e. it was recorded before the books existed.
5. **Not resolvable here:**
   - overpayments, which need the refund flow;
   - disputes with no shortage;
   - "customer pays later";
   - merchant-collection differences;
   - any automatic write-off below a tolerance (no tolerance is approved).
6. **Daily reconciliation:**
   - **Policy:** `courier.cash_remittance` `{dueAfterHours}`, default 24 (D-012 "daily"), set by Finance per market.
   - **Worker job:** every `CASH_RECONCILIATION_INTERVAL_MINUTES` (60), it records one snapshot per courier, market and local day. The day is the **courier's city** day, since markets have no time zone. Each snapshot holds held cash, books, open shortages, the oldest cash still held (first in, first out) and whether it is overdue.
   - **Idempotent:** a unique key means each day is written once, and days already recorded are skipped before any figures are computed. The first run is one interval after start-up.
   - **Flags only:** it never posts, blocks a courier or declares a shortage, because a shortage needs a person and a reason.
7. **Permissions:**
   - reading needs `courier_cash.read` (Operations, Finance, Support);
   - closing, proposing, approving and rejecting need `courier_cash.record` (Finance and SUPER_ADMIN), with the user-id separation above.

   There is no separate approver role: the separation is between people, and the pilot's Finance team is small.

## Consequences

- **Approvals need two people:** Finance needs at least two people with `courier_cash.record` (Finance or SUPER_ADMIN).
- **Development rules:** all new postings (shortage, resolutions) are development rules and are not for real money until the accountant's review (D-013).
- **Older couriers:** for couriers who collected cash before the books existed, the books stay lower than cash in hand. The screens call this a "difference", not a shortage.
- **Not done:**
  - **cash recovered after a remittance shortage:** §4.5 also allows the money to come back later (Dr `platform_cash` / Cr `cash_remittance_suspense`, under four eyes). Until it is built, Finance should not close while the courier promises to bring the rest;
  - resolution of overpayments and disputes, with the refund flow;
  - notifications to Finance about overdue cash;
  - a screen for the daily records, which are available through `GET /admin/cash-reconciliation/days`.

## Addition (T-SETTLEMENT-009): hand-ins by order

A hand-in now names the collected orders it covers (`courier_cash_coverage`), and a declared shortage is linked to the orders it leaves. What is not covered equals the cash in hand, so the exposure limit is unchanged; "oldest held" and overdue use the oldest uncovered order instead of first in, first out. Every hand-in has a numbered receipt, the courier confirms or disputes it once, and a second person notes a dispute as reviewed. No posting rule changed. A partly covered order is possible at a close, when Finance explicitly allows it for the newest chosen order (the courier brought less and cash recovery after a shortage is not built), and in rows backfilled from before. Existing hand-ins were backfilled oldest first and are not sent to couriers for an answer.
