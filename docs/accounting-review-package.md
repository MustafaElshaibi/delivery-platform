# Accounting review package (D-012, D-013)

**Development design for qualified accountant and owner review. This is not a compliance claim and is not approval for real-money production use.** Every amount below is in integer minor units. Every account is scoped to one market and currency; party accounts also have an owner. The [code catalogue](../apps/api/src/modules/ledger/domain/account-catalogue.ts) contains the authoritative English and Arabic names and normal side.

## Chart of accounts

| Type      | Codes                                                                                                                                                                                      | Normal side |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| Asset     | `platform_cash`, `bank_clearing`, `courier_cash_in_hand`, `payment_provider_clearing`, `merchant_receivable`, `courier_receivable`, `cash_collection_suspense`, `cash_remittance_suspense` | Debit       |
| Liability | `merchant_payable`, `courier_payable`, `refunds_payable`, `customer_prepayments`, `cash_overpayment_suspense`                                                                              | Credit      |
| Revenue   | `revenue_commission`, `revenue_delivery_fee`, `cash_rounding_result`                                                                                                                       | Credit      |
| Expense   | `expense_courier_cost`, `expense_platform_discount`, `expense_courier_compensation`, `expense_merchant_compensation`, `expense_cash_loss`, `expense_processing_fees`                       | Debit       |

`cash_rounding_result` is a net result account: a rounding loss is a debit to the same code. Its classification and presentation need accountant review. Existing posted codes are never renamed or edited. Corrections use reversing transactions.

## Rules that exist today

Each rule below is **version 1** of a code-defined posting rule in the registry (ADR-0038; `apps/api/src/modules/ledger/domain/posting-rules/`). The running rules, their versions, review status and golden examples are listed by `GET /api/v1/admin/accounting/posting-rules` (`accounting.read`), so the reviewed text is the running text. Every posting stores its rule key and version; a replay always uses the stored version. Rule keys: `cash.delivery_collected.platform_courier`, `courier.payout_accrued`, `cash.handover_received`, `cash.remittance_shortage`, `cash.discrepancy_resolved`, `refund.liability.cash_overpayment`, `refund.disbursed.cash`. All are `DEVELOPMENT` until an accountant approves them in a commit that cites the approval. `settlement.normalised.merchant` (N11, statement approval: offsets a merchant's payable against their receivable; [§4.4](settlement-lifecycle.md#44-normalisation-at-approval-n11)) is also `DEVELOPMENT` and awaits review. So are the R6 rules: `payout.settled.bank` and `payout.settled.cash` (N12, N13: a confirmed manual payout debits the payable, one line per statement, and credits `bank_clearing` or `platform_cash`) and `payout.settled.provider` (N12 for a provider payout; credits `bank_clearing`; question for the accountant: should provider money have its own clearing account?) and `payout.fee.platform` (N14: the platform bears the provider's payout fee, debits `expense_processing_fees` and credits `bank_clearing`, posted once from a confirmed fee, no statement claim; D-041). A returned payout reverses `payout.settled` (D-036). Also `settlement.collection_received.bank` and `.cash` (N15: money from a merchant who owes debits `bank_clearing` or `platform_cash` and credits `merchant_receivable`).

The following are implemented development postings, not accountant-approved policy. Zero lines are omitted. `B` = commission base, `C` = commission, `Dp` = platform discount, `F` = platform-owned delivery fee, `R` = rounded cash due, `K` = cash kept by courier, `ρ` = signed rounding result.

| Event                                  | Debit                                                                                                                                    | Credit                                                                                                                                                      |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Platform-courier cash delivery         | `courier_cash_in_hand` K; `expense_platform_discount` Dp; `cash_rounding_result` when ρ < 0; `cash_collection_suspense` R − K when K < R | `merchant_payable` B − C; `revenue_commission` C; `revenue_delivery_fee` F; `cash_rounding_result` when ρ > 0; `cash_overpayment_suspense` K − R when K > R |
| Courier pay accrual at delivery        | `expense_courier_cost` payout                                                                                                            | `courier_payable` payout                                                                                                                                    |
| Courier hands cash to Finance          | `platform_cash` amount                                                                                                                   | `courier_cash_in_hand` amount                                                                                                                               |
| Cash close shortage                    | `cash_remittance_suspense` shortage                                                                                                      | `courier_cash_in_hand` shortage                                                                                                                             |
| Four-eyes finding: courier responsible | `courier_receivable` shortage                                                                                                            | `cash_collection_suspense` or `cash_remittance_suspense` shortage                                                                                           |
| Four-eyes finding: write-off           | `expense_cash_loss` shortage                                                                                                             | the same suspense account                                                                                                                                   |
| Cash overpayment refund approved (S7)  | `cash_overpayment_suspense` A                                                                                                            | `refunds_payable` A                                                                                                                                         |
| Cash refund confirmed, handover        | `refunds_payable` A; `cash_rounding_result` ρ                                                                                            | `platform_cash` A + ρ                                                                                                                                       |
| Cash refund confirmed, bank transfer   | `refunds_payable` A                                                                                                                      | `bank_clearing` A                                                                                                                                           |

**Cash refund examples (minor units, cash increment 100):** A = 10000: handover 10000, ρ = 0. A = 9950: handover 10000, ρ = 50 (rounding loss, D-043); bank transfer 9950 exactly. Review questions: whether the rounding loss belongs in `cash_rounding_result`; whether an overpayment left unclaimed should ever leave suspense (no rule exists).

Source keys and timing are in [payments and settlements](payments-and-settlements.md#47-implementation-session-24-t-pay-cash-003). Merchant-courier completion and courier pay additions and compensation have **no ledger posting yet**.

## Proposed rules — needs accountant review; not wired into code

| Event                       | Proposed debit                                                   | Proposed credit / decision to review                                                                                                                                              |
| --------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Merchant-courier cash order | `merchant_receivable` for platform commission                    | `revenue_commission`; merchant-owned delivery fee stays outside platform revenue. Review any platform discount reimbursement as `expense_platform_discount` / `merchant_payable`. |
| Courier pay addition        | `expense_courier_cost` or `expense_courier_compensation`         | `courier_payable`; classify each reason.                                                                                                                                          |
| Merchant compensation       | `expense_merchant_compensation`                                  | `merchant_payable`.                                                                                                                                                               |
| Refund approved             | reversal or reduction of original revenue/payable as appropriate | `refunds_payable`; allocation requires original-line tracing.                                                                                                                     |
| Refund disbursed            | `refunds_payable`                                                | `platform_cash`, `bank_clearing`, or `payment_provider_clearing`; provider outcome must be confirmed.                                                                             |
| Provider captured funds     | `payment_provider_clearing`                                      | `customer_prepayments` until order fulfilment; recognition timing requires review.                                                                                                |
| Provider processing fee     | `expense_processing_fees`                                        | `payment_provider_clearing` or bank settlement, only on confirmed fee.                                                                                                            |
| Rounding                    | loss: `cash_rounding_result`                                     | gain: `cash_rounding_result`; classification of net result open.                                                                                                                  |
| Discrepancy                 | appropriate suspense at observed amount                          | corresponding custody account; later resolution requires approved evidence and reversal/adjustment.                                                                               |

The full proposed matrix for these and the settlement events (normalisation, payouts, collections, adjustment templates), with balanced examples and the review questions, is in [settlement-lifecycle.md §3 and §12](settlement-lifecycle.md#3-posting-matrix-non-online-events) (ADR-0038).

## Online payment rules (T-SETTLEMENT-002 R9; DEVELOPMENT rules, not accountant-approved)

The online postings of [payment-lifecycle.md §8](payment-lifecycle.md) are registry rules too, so they appear in `GET /admin/accounting/posting-rules` with their golden examples. Their lines are the ones the payment slices already posted; R9 only changed how they are posted.

| Row             | Rule key                                                                                     | Debit                                                    | Credit                                                                   | Status                                                  |
| --------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------- |
| P1              | `online.captured`                                                                            | `payment_provider_clearing`                              | `customer_prepayments`                                                   | Posted                                                  |
| P2              | `online.provider_fee`                                                                        | `expense_processing_fees`                                | `payment_provider_clearing`                                              | Posted when the fee is known                            |
| P3, P8b         | `online.order_completed.platform_courier`                                                    | `customer_prepayments`, `expense_platform_discount`      | `merchant_payable` (B − C), `revenue_commission`, `revenue_delivery_fee` | Posted at delivery                                      |
| P3m             | `online.order_completed.merchant_courier`                                                    | `customer_prepayments`, `expense_platform_discount`      | `merchant_payable` (B − C + F), `revenue_commission`                     | Posted when the store's courier delivers, only where the market allows it (D-056) |
| P4, P8a         | `refund.liability.prepayment`                                                                | `customer_prepayments`                                   | `refunds_payable`                                                        | Posted                                                  |
| P5              | `refund.disbursed`                                                                           | `refunds_payable`                                        | `payment_provider_clearing`                                              | Posted                                                  |
| P9              | `refund.liability.completed`                                                                 | merchant payable, commission, delivery fee, compensation | `expense_platform_discount`, `refunds_payable`                           | Posted; allocation per D-032                            |
| P10, P11a, P11b | `online.unapplied_capture`, `online.unapplied_receipt`, `refund.liability.unapplied_receipt` | see rule listing                                         | see rule listing                                                         | Posted                                                  |
| P12             | `provider.payout_settled`                                                                    | `bank_clearing`                                          | `payment_provider_clearing`                                              | Registered, not posted: no provider payout feed yet; net amount (D-057) |

P6 posts nothing and P7 reverses P5. P3m is chosen by who actually delivered, not by the order's configured delivery mode. A provider fee on a mismatched capture (P11a) is posted as P2 (D-060). Production refuses the rules that need approval (settlement-lifecycle §8.3). Questions for the accountant are in payment-lifecycle §8 (recognition timing, fees, the `unapplied_provider_receipts` account, post-completion refund allocation) and settlement-lifecycle §12 question 1 (principal or agent, which decides P3m).

## Authorised adjustment templates (T-SETTLEMENT-002 R8; DEVELOPMENT rules, not accountant-approved)

Each template is a registry rule (`adjustment.<template>`, kind the same, source `ledger_adjustment`), proposed by one person, approved by another, with a reason and optional private evidence. The running rules and their golden examples are listed by `GET /admin/accounting/posting-rules`.

| Template                        | Debit                           | Credit                 | Status                                                                                                                                                                                  |
| ------------------------------- | ------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `COMMISSION_UNDERCHARGED`       | `merchant_payable`              | `revenue_commission`   | Enabled by default                                                                                                                                                                      |
| `COMMISSION_OVERCHARGED`        | `revenue_commission`            | `merchant_payable`     | Enabled by default                                                                                                                                                                      |
| `MERCHANT_GOODWILL_CREDIT`      | `expense_merchant_compensation` | `merchant_payable`     | Enabled by default                                                                                                                                                                      |
| `COURIER_GOODWILL_CREDIT`       | `expense_courier_compensation`  | `courier_payable`      | Enabled by default                                                                                                                                                                      |
| `COURIER_RECEIVABLE_RECOVERY`   | `courier_payable`               | `courier_receivable`   | Off by default; per case, only where `settlement.courier_receivable_offset` is on, and only up to the courier's receivable (D-038)                                                      |
| `COURIER_PAY_REDUCTION`         | `courier_payable`               | `expense_courier_cost` | Cannot be enabled: reductions are not approved                                                                                                                                          |
| `MERCHANT_RECEIVABLE_WRITE_OFF` | none                            | `merchant_receivable`  | No rule: the debit account is not decided (settlement-lifecycle §12, question 7)                                                                                                        |
| `REVERSAL`                      | mirror of the original          | mirror of the original | Only postings made by an adjustment (`sourceType` `ledger_adjustment`); every other posting is refused; a reversal is never reversed; refused if it would drive a receivable below zero |

Questions for the accountant: the classification of goodwill as compensation expense (merchant and courier), whether commission corrections belong in `revenue_commission` in the current period, and the write-off account.

## Office and courier cash (T-SETTLEMENT-008; DEVELOPMENT rules, not accountant-approved)

The rules `office.*` and their accounts are in [settlement-lifecycle §13](settlement-lifecycle.md#13-office-and-courier-cash-t-settlement-008).
They stay refused in production until confirmed. Please confirm:

1. The accounts: cash in transit, office cash suspense, employee receivable, held surplus, held extra
   courier cash, the company books account as equity, and bank charges as their own expense.
2. A short bank count treated like an office shortage (suspense, then loss or employee debt).
3. The limit on transfers to the company books (§13.3): is anything missing from what must stay?
4. How long unclaimed money stays held, and how an employee debt is collected.

## Worked scenarios (minor units, illustrative only)

1. **Platform courier:** merchandise B 10,000, commission C 1,000, delivery fee F 2,000, no discount or rounding. Customer pays K = R = 12,000. Dr courier cash 12,000; Cr merchant payable 9,000, commission revenue 1,000, delivery revenue 2,000. Courier earns 500: Dr courier expense 500 / Cr courier payable 500. Handover 12,000: Dr platform cash / Cr courier cash 12,000.
2. **Merchant courier (proposal):** same B/C/F, merchant owns the 2,000 delivery fee and keeps the 12,000 cash. Proposed Dr merchant receivable 1,000 / Cr commission revenue 1,000. No platform cash or delivery revenue. This flow is not implemented.
3. **Platform-funded discount:** B 10,000, C 1,000, Dp 500, F 2,000, K = R = 11,500. Existing rule: Dr courier cash 11,500 and discount expense 500; Cr merchant payable 9,000, commission revenue 1,000, delivery revenue 2,000.
4. **Cash shortage:** expected R 12,000, K 11,700. Existing delivery rule adds Dr collection suspense 300. If a separate remittance of 11,700 is counted as 11,500, existing close moves 200 from courier cash to remittance suspense. Neither shortage automatically becomes courier debt. Four-eyes review decides receivable or loss.
5. **Refund (proposal):** an approved 1,000 refund first creates a 1,000 liability (`refunds_payable`) against an accountant-approved reversal of the original allocation. Confirmed payment later Dr refunds payable 1,000 / Cr bank clearing 1,000. The approval and disbursement must have distinct source keys.

## Offers and promo codes (ADR-0048; needs accountant confirmation)

No account or posting rule was added. The accountant is asked to confirm:

1. A **store offer** (`Dm`) is a price reduction by the merchant: merchant payable and commission are computed on `S0 − Dm`, nothing is posted for `Dm` itself, and commission is charged on the reduced amount.
2. A **platform code** (`Dp`) is a platform expense (`expense_platform_discount`), recognised at completion, with merchant payable and commission unchanged; whether it is instead a reduction of revenue, and its tax treatment, are open.
3. A **merchant-courier cash order** with a platform code makes the platform owe `Dp` to the merchant (`merchant_payable`), offset against the commission receivable.
4. A **refund** of a discounted line returns what the customer paid for it; `Dp` of that line is reversed from the expense account. A refund gives nothing back to the code's budget or the customer's use of it.

## Open principal-or-agent decision

**Owner and qualified accountant must decide whether the platform is principal or agent for each relevant transaction component and market.** Principal treatment may require gross merchandise revenue and a corresponding cost/payable; agent treatment may recognize only commission and platform-owned delivery fees. The current development postings follow the latter presentation for cash orders, but that is not a final revenue-recognition decision. Review contracts, control of goods/service, refund responsibility, fee ownership, taxes, and timing before commercial launch. D-013 remains conditional.
