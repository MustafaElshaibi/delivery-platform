# Posting rules, settlement statements and payouts

> **Status: design of 2026-12-11; slices R1 to R10 are built** (registry, accruals, statements, approval and schedules, manual payouts and collections, provider port with a fake adapter and reconciliation, adjustments, online rules, finance screens; notes in section 10).
>
> **Not built:** a real payout adapter (D-018a), the nightly ledger reconciliation job (section 7.4), a bound production posting gate and the rule-review readiness check (section 8.3), payout notifications, and the wiring of P3m and P12.
>
> - **Decisions:** [ADR-0038](adr/0038-posting-rules-settlements-and-payouts.md).
> - **Tasks:** T-SETTLEMENT-002 (posting rules), T-SETTLEMENT-004 (statements and payouts) and T-REQ-005 (commission, fee and settlement model).
> - **No accounting approval.** Every posting below is a **development rule** for a qualified accountant and the owner to review (D-012/D-013).
> - **Production stays disabled.** Real-money postings, statements and payouts stay disabled in production until that review and the environment gates in section 8.3.
> - **Fixture amounts only.** Every amount is an illustrative fixture in minor units, not an approved price, rate or fee.
> - **Reused, not redesigned:**
>   - the online postings P1–P12 in [`payment-lifecycle.md` §8](payment-lifecycle.md#8-ledger-posting-matrix-online-flows);
>   - the cash postings already built in [`payments-and-settlements.md` §4.7–§4.8](payments-and-settlements.md#47-implementation-session-24-t-pay-cash-003);
>   - the chart of accounts and reports of [ADR-0034](adr/0034-accounting-chart-and-reports.md).
>
> D-036 to D-043 were approved with their recommended defaults (2026-12-11); later questions are D-044 onwards. See [`open-decisions.md`](open-decisions.md#proposed-with-the-settlement-design-2026-12-11-adr-0038-open).

## Contents

1. [Concepts and ownership](#1-concepts-and-ownership)
2. [Posting-rule registry](#2-posting-rule-registry)
3. [Posting matrix (non-online events)](#3-posting-matrix-non-online-events)
4. [Settlement statements](#4-settlement-statements)
5. [Payouts and collections](#5-payouts-and-collections)
6. [Data model](#6-data-model)
7. [Concurrency, idempotency, events and jobs](#7-concurrency-idempotency-events-and-jobs)
8. [Configuration, permissions and gates](#8-configuration-permissions-and-gates)
9. [Crash and UNKNOWN scenarios](#9-crash-and-unknown-scenarios)
10. [Implementation slices](#10-implementation-slices)
11. [Financial model and snapshot boundaries (T-REQ-005)](#11-financial-model-and-snapshot-boundaries-t-req-005)
12. [Accounting-review questions](#12-accounting-review-questions)

## 1. Concepts and ownership

| Concept            | Meaning                                                                                                                                                                                                                                                                                                        | Owner (module)                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **Posting rule**   | A code-defined, versioned, pure function: event input → balanced ledger lines                                                                                                                                                                                                                                  | `ledger` (registry); the business module supplies the input               |
| **Business event** | Something that moves money or an obligation: a delivery, an approval, a payout confirmation                                                                                                                                                                                                                    | The module that owns the event (ordering, delivery, payments, settlement) |
| **Stream**         | A family of party accounts settled together. `MERCHANT` = `merchant_payable` + `merchant_receivable`. `COURIER_EARNINGS` = `courier_payable` (+ `courier_receivable` only under D-038). Courier cash remittance (`courier_cash_in_hand`) is **not** a stream: the existing close (T-SETTLEMENT-003) handles it | `settlement`                                                              |
| **Statement**      | An immutable snapshot of one party's stream in one market and currency up to a cutoff. It claims ledger entries                                                                                                                                                                                                | `settlement`                                                              |
| **Claim**          | A row that assigns one ledger entry to one live statement (at most one)                                                                                                                                                                                                                                        | `settlement`                                                              |
| **Carry**          | A row that rolls an approved statement's unpaid remainder (positive or negative) into a later statement                                                                                                                                                                                                        | `settlement`                                                              |
| **Payout**         | A proposal to pay a party an amount, allocated across approved statements; four-eyes approved; executed manually or by a provider; posted only on confirmation                                                                                                                                                 | `settlement`                                                              |
| **Collection**     | Money received from a merchant who owes the platform (negative position)                                                                                                                                                                                                                                       | `settlement`                                                              |
| **Adjustment**     | A four-eyes, template-based ledger correction, or a reversal of a named transaction                                                                                                                                                                                                                            | `ledger`                                                                  |

The new `settlement` module owns `settlement_*`, `payout_destinations` and the payout case tables. It uses the ledger only through `ledger.public.ts`:

- `PostingService.record`;
- a read port `LedgerSettlementReader`, which lists unclaimed stream entries and party balances.

The one cross-module database reference is `settlement_entry_claims.ledger_entry_id → ledger_entries(id)` (ADR-0038, alternatives). Ledger entries are immutable, so the foreign key's key-share lock never blocks a writer.

**Invariants (never configurable):**

- balanced double entry;
- positive integer minor units (`BIGINT`, ≤ 10^15 per amount, D-003a);
- permanent source idempotency;
- one market and one currency per transaction and per statement;
- immutable postings and snapshots;
- corrections only by reversal or adjustment;
- posting atomic with its business event;
- four eyes by user id;
- no completed payout before authoritative confirmation;
- UNKNOWN never assumed failed;
- no netting of courier cash in hand against earnings.

## 2. Posting-rule registry

### 2.1 Shape

```ts
// ledger/domain/posting-rules/rule.ts (framework-free)
interface PostingRule<I> {
  readonly key: string; // e.g. 'cash.delivery_collected.platform_courier'
  readonly version: number; // 1, 2, …; a new version is a new object
  readonly kind: string; // ledger kind: part of the permanent idempotency key
  readonly sourceType: string; // ledger source_type: part of the key
  readonly accounts: readonly AccountCode[]; // the only codes the rule may emit
  readonly review:
    { status: 'DEVELOPMENT' } | { status: 'ACCOUNTING_APPROVED'; ref: string; date: string };
  readonly input: ZodType<I>; // amounts as bigint, ids, market, currency
  build(input: I): RuleLine[]; // pure; zero lines omitted
  readonly examples: readonly GoldenExample<I>[]; // input → exact lines
}
```

- `RuleLine` is `{ code, ownerId | null, side, amountMinor }`. The owner type comes from the catalogue, so a rule cannot put a merchant id on a platform account.
- `POSTING_RULES` is a frozen array. `ruleFor(key, version)` and `currentVersion(key)` are the only lookups.
- **Several rules may share one `kind`** when they are alternatives for the same event. For example, the platform-courier and merchant-courier variants of a cash delivery both use `cash.delivery_collected`/`payment`. The permanent key then blocks posting both for one payment, whatever the mode.

### 2.2 Validation (startup and unit tests; startup failure stops the process)

1. `(key, version)` is unique.
2. Every code is in `ACCOUNT_CATALOGUE`, and the owner kinds match the catalogue.
3. A `kind` always maps to the same `sourceType`. The registry also includes the existing kinds (`cash.*`, `courier.payout_accrued`, `online.*`, `refund.*`).
4. Every golden example produces exactly its expected lines, and they balance.
5. **Property tests** (fast-check, 1,000 random inputs within D-003a bounds):
   - balanced per currency;
   - every line > 0;
   - no codes outside `accounts`;
   - deterministic: the same input gives the same lines;
   - no `number` arithmetic (lint rule plus a test that `build` rejects non-bigint input).
6. Each version's `examples` are frozen. Changing an existing version's output fails a snapshot test, so a change must be a new version.

### 2.3 Versioning and replay

- **Ledger columns.** `ledger_transactions` gains `rule_key text NULL` and `rule_version int NULL`, with `CHECK ((rule_key IS NULL) = (rule_version IS NULL))`. Historical rows stay `NULL`. The columns are written at insert only (the ledger is append-only).
- **Version resolution.** A posting is atomic with its business event, so a replay happens only when a posting for the same `(source_type, source_id, kind)` already exists. `PostingService` then rebuilds the lines with **that transaction's** `rule_key`/`rule_version`. With no prior posting, it uses `currentVersion(key)`. No business table needs a rule-version column.
- **Replay** must reproduce the same lines: identical lines return `replayed: true`; different lines are `LEDGER_POSTING_CONFLICT`, as today. A test deploys v2 between a first post and its replay to prove the stored version wins. A historical posting with `NULL` rule columns is replayed with version 1 of its rule (the golden tests prove v1 equals the old builders).
- **Migration of existing code.** `payments/domain/cash-postings.ts` and the review postings become version 1 of:
  - `cash.delivery_collected.platform_courier`;
  - `courier.payout_accrued`;
  - `cash.handover_received`;
  - `cash.remittance_shortage`;
  - `cash.discrepancy_resolved`.

  Golden tests compare v1 with the current builders on the existing worked examples line for line before the old builders are deleted.

### 2.4 `PostingService` (ledger public API)

```ts
record(tx, { rule: RuleRef /* key + resolved version */, sourceId, marketId, currency, input, metadata? })
  → { transactionId, replayed }
```

`record` works in five steps:

1. It validates `input` with the rule's schema. It refuses a currency that differs from the market's (`LEDGER_CURRENCY_MISMATCH`).
2. It builds the lines and runs `validatePosting`.
3. It ensures the accounts (code, owner, market, currency) lazily.
4. It posts with `LedgerService.post`, adding the rule columns.
5. It refuses with `POSTING_RULE_NOT_APPROVED` when the production gate (section 8.3) applies and the rule is `DEVELOPMENT`.

It runs in the **caller's transaction**. There is no outbox hop and no posting job.

### 2.5 Listing for review

`GET /api/v1/admin/accounting/posting-rules` (`accounting.read`) returns:

- every rule's key, version, kind, source type, accounts, review status;
- its golden examples, rendered with the currency exponent.

The [accounting review package](accounting-review-package.md) links to it, so the reviewed rules are the running rules.

### 2.6 Event catalogue

| Event                                           | Rule key(s)                                                                                                    | Kind / source                                              | Built?                                                       | Owning task               |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------ | ------------------------- |
| Cash delivery, platform courier                 | `cash.delivery_collected.platform_courier`                                                                     | `cash.delivery_collected` / `payment`                      | ✅ (v1 = today)                                              | T-PAY-CASH-003            |
| Cash delivery, merchant courier                 | `cash.delivery_collected.merchant_courier`                                                                     | same kind and source (one collection per payment)          | rule in R2, wired by T-DELIVERY-011                          | T-DELIVERY-011            |
| Courier pay at delivery                         | `courier.payout_accrued`                                                                                       | `courier.payout_accrued` / `delivery_assignment`           | ✅                                                           | T-DELIVERY-010            |
| Courier cash handover / close shortage / review | `cash.handover_received`, `cash.remittance_shortage`, `cash.discrepancy_resolved.*`                            | existing                                                   | ✅                                                           | T-SETTLEMENT-003          |
| Courier pay addition                            | `courier.addition_accrued.{cost,compensation}`                                                                 | `courier.addition_accrued` / `courier_pay_addition`        | R3 (D-040)                                                   | T-DELIVERY-012            |
| Compensation                                    | `compensation.accrued.{merchant,courier}`                                                                      | `compensation.accrued` / `compensation_proposal`           | R3 (D-040)                                                   | T-DELIVERY-014            |
| Online P1–P3, P8b, P12                          | `online.captured`, `online.provider_fee`, `online.order_completed.platform_courier`, `provider.payout_settled` | per payment-lifecycle §8                                   | ✅ registered in R9 (P12 not wired: no provider payout feed) | T-PAYMENT-001…005         |
| Online P4, P5, P8a, P9–P11                      | `refund.liability.*`, `refund.disbursed`, `online.unapplied_*`                                                 | per payment-lifecycle §8                                   | ✅ registered with the payment slices                        | T-PAYMENT-004             |
| Online completion, merchant courier             | `online.order_completed.merchant_courier` (P3m, section 3.3)                                                   | `online.order_completed` / `payment`                       | rule registered in R9, not wired (as N6)                     | T-PAYMENT, T-DELIVERY-011 |
| Cash refund after completion                    | `refund.liability.post_completion` (= P9 lines)                                                                | `refund.liability` / `refund`                              | payment S4/S7 (D-032)                                        | T-PAYMENT-004             |
| Cash refund disbursed                           | `refund.disbursed.cash`                                                                                        | `refund.disbursed` / `refund`                              | payment S7                                                   | T-PAYMENT-004             |
| Item claim, store at fault                      | `refund.liability.item_claim_store`                                                                            | `refund.liability` / `refund`                              | registered (DEVELOPMENT, D-173i)                             | T-PAYMENT-009             |
| Item claim, platform at fault or goodwill       | `refund.liability.item_claim_platform`                                                                         | `refund.liability` / `refund`                              | registered (DEVELOPMENT, D-173j)                             | T-PAYMENT-009             |
| Overpayment refund                              | `refund.liability.overpayment`                                                                                 | `refund.liability` / `refund`                              | payment S7                                                   | T-PAYMENT-004             |
| Statement normalisation (offset)                | `settlement.normalised.merchant`                                                                               | `settlement.normalised` / `settlement_statement`           | ✅ (R5)                                                      | T-SETTLEMENT-004          |
| Payout confirmed                                | `payout.settled.{bank,cash,provider}`                                                                          | `payout.settled` / `settlement_payout`                     | R6                                                           | T-SETTLEMENT-004          |
| Payout returned after success (D-036)           | `reverse(payout.settled)`                                                                                      | reversal                                                   | R7                                                           | T-SETTLEMENT-004          |
| Payout fee                                      | `payout.fee.platform`                                                                                          | `payout.fee` / `settlement_payout`                         | R7 (D-041)                                                   | T-SETTLEMENT-004          |
| Collection from a merchant                      | `settlement.collection_received.{bank,cash}`                                                                   | `settlement.collection_received` / `settlement_collection` | R6                                                           | T-SETTLEMENT-004          |
| Authorised adjustment                           | `adjustment.<template>`                                                                                        | `adjustment.<template>` / `ledger_adjustment`              | R8                                                           | T-SETTLEMENT-002          |
| Manual reversal                                 | `LedgerService.reverse`                                                                                        | `ledger.reversal` / existing                               | R8 (four-eyes wrapper)                                       | T-SETTLEMENT-002          |

## 3. Posting matrix (non-online events)

**Example values** (the [§4 order](payments-and-settlements.md#4-posting-rules-and-worked-examples), market ADEN, YER, exponent 2, cash increment 100):

| Value                              | Minor units |
| ---------------------------------- | ----------- |
| Items after merchant discounts (B) | 244950      |
| Commission (C)                     | 36743       |
| Platform discount (Dp)             | 15000       |
| Delivery fee (F)                   | 80000       |
| Exact payable (E)                  | 309950      |
| Cash payable (R)                   | 310000      |
| Rounding (ρ)                       | +50         |
| Courier pay                        | 60000       |
| Merchant share (B − C)             | 208207      |

Every row below was checked by a script: Σ debit = Σ credit. Zero lines are omitted.

### 3.1 Matrix

| #   | Event (in which transaction)                                                                                                                                        | Kind / source                                                  | Debit                                                                                              | Credit                                                                                                         | Check                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| N1  | Cash delivered, platform courier (built; the delivered tx)                                                                                                          | `cash.delivery_collected` / `payment`                          | `courier_cash_in_hand` 310000; `expense_platform_discount` 15000                                   | `merchant_payable` 208207; `revenue_commission` 36743; `revenue_delivery_fee` 80000; `cash_rounding_result` 50 | 325000 = 325000                              |
| N2  | Courier pay earned (built; delivered tx)                                                                                                                            | `courier.payout_accrued` / `delivery_assignment`               | `expense_courier_cost` 60000                                                                       | `courier_payable` 60000                                                                                        | ✓                                            |
| N3  | Courier cash handed in (built; handover tx)                                                                                                                         | `cash.handover_received` / `courier_cash_handover`             | `platform_cash` 310000                                                                             | `courier_cash_in_hand` 310000                                                                                  | ✓                                            |
| N4  | Close with a shortage of 5000 (built)                                                                                                                               | `cash.remittance_shortage` / `cash_discrepancy`                | `cash_remittance_suspense` 5000                                                                    | `courier_cash_in_hand` 5000                                                                                    | ✓                                            |
| N5  | Shortage review approved (built): courier responsible, or write-off                                                                                                 | `cash.discrepancy_resolved` / `cash_discrepancy`               | `courier_receivable` 5000, or `expense_cash_loss` 5000                                             | `cash_remittance_suspense` 5000                                                                                | ✓                                            |
| N6  | Cash delivered, **merchant courier** (delivered tx, T-DELIVERY-011). F belongs to the merchant; the merchant keeps the cash; the platform is owed C + ρ and owes Dp | `cash.delivery_collected` / `payment`                          | `merchant_receivable` 36793 (C + ρ); `expense_platform_discount` 15000                             | `revenue_commission` 36743; `cash_rounding_result` 50; `merchant_payable` 15000                                | 51793 = 51793                                |
| N6′ | Same with a rounding loss (F 79990 → E 309940, R 309900, ρ −40)                                                                                                     | same                                                           | `merchant_receivable` 36703 (C − 40); `cash_rounding_result` 40; `expense_platform_discount` 15000 | `revenue_commission` 36743; `merchant_payable` 15000                                                           | 51743 = 51743                                |
| N7  | Courier pay addition approved (calculated additions are approved at creation; manual ones at four-eyes approval). Waiting time 5000                                 | `courier.addition_accrued` / `courier_pay_addition`            | `expense_courier_cost` 5000 (failed-delivery pay: `expense_courier_compensation`, D-040)           | `courier_payable` 5000                                                                                         | ✓                                            |
| N8  | Compensation approved (four eyes, T-DELIVERY-014): merchant 25000                                                                                                   | `compensation.accrued` / `compensation_proposal`               | `expense_merchant_compensation` 25000 (courier: `expense_courier_compensation`)                    | `merchant_payable` 25000 (courier: `courier_payable`)                                                          | ✓                                            |
| N9  | Cash refund of line L2 after completion, merchant-caused (payment S4/S7; who bears it is D-032). Same lines as P9                                                   | `refund.liability` / `refund`                                  | `merchant_payable` 98210; `revenue_commission` 17331                                               | `expense_platform_discount` 7075; `refunds_payable` 108466                                                     | 115541 = 115541                              |
| N9d | That refund paid in cash, second-person confirmation (S7)                                                                                                           | `refund.disbursed` / `refund`                                  | `refunds_payable` 108466                                                                           | `platform_cash` 108466                                                                                         | ✓ (cash rounding of the disbursement: D-043) |
| N10 | Overpayment kept by the courier, refund approved (S7)                                                                                                               | `refund.liability` / `refund`                                  | `cash_overpayment_suspense` 10000                                                                  | `refunds_payable` 10000                                                                                        | ✓; then N9d-style disbursement               |
| N11 | **Statement normalisation** at approval (section 4.4): merchant-courier merchant with payable 15000 and receivable 36793 in the statement                           | `settlement.normalised` / `settlement_statement`               | `merchant_payable` 15000                                                                           | `merchant_receivable` 15000                                                                                    | ✓; the position is now receivable 21793      |
| N12 | **Payout confirmed**, bank (one debit line per statement allocation; section 5.1). Partial payout 150000                                                            | `payout.settled` / `settlement_payout`                         | `merchant_payable` 150000                                                                          | `bank_clearing` 150000                                                                                         | ✓                                            |
| N13 | Courier earnings paid in cash at the office (pay 60000 + addition 5000)                                                                                             | `payout.settled` / `settlement_payout`                         | `courier_payable` 65000                                                                            | `platform_cash` 65000                                                                                          | ✓                                            |
| N14 | Payout fee confirmed, borne by the platform (D-041)                                                                                                                 | `payout.fee` / `settlement_payout`                             | `expense_processing_fees` 500                                                                      | `bank_clearing` 500                                                                                            | ✓                                            |
| N15 | **Collection confirmed** from a merchant who owes 21793 (second person, evidence)                                                                                   | `settlement.collection_received` / `settlement_collection`     | `bank_clearing` 21793 (or `platform_cash`)                                                         | `merchant_receivable` 21793                                                                                    | ✓                                            |
| N16 | Adjustment template `COMMISSION_UNDERCHARGED` (four eyes)                                                                                                           | `adjustment.commission_undercharged` / `ledger_adjustment`     | `merchant_payable` 1000                                                                            | `revenue_commission` 1000                                                                                      | ✓; `COMMISSION_OVERCHARGED` is the mirror    |
| N17 | Courier receivable recovered from earnings (D-038 approved: per case, four eyes, only where the market's offset policy is on, up to the reviewed receivable)        | `adjustment.courier_receivable_recovery` / `ledger_adjustment` | `courier_payable` 5000                                                                             | `courier_receivable` 5000                                                                                      | ✓                                            |
| N18 | Payout returned by the bank after success (D-036)                                                                                                                   | `reverse(N12)`                                                 | `bank_clearing` 150000                                                                             | `merchant_payable` 150000                                                                                      | ✓; the outstanding is restored               |

**Other events: no posting, by design.**

- `STORE_FIRST_THEN_PLATFORM` fallback: the delivered tx uses N1 or N6 by the **actual** mode. The ownership change is a `delivery_fee_ownership_changes` row (§4.4 of payments-and-settlements), not a posting.
- Cancellation before pickup, payment void, failed delivery (no revenue).
- Merchant-courier collection discrepancy (D-012: a `cash_discrepancies` row; the cash is in the merchant's custody).
- Delivery fee and commission as separate events: they are lines of N1/N6/P3. Commission corrections are N16; commission reversal on refund is N9/P9.
- Merchant-funded discounts: they reduce B, so the merchant receives less and commission is computed on less. There is no separate line.

**Adjustment templates (R8; each is a registry rule, four eyes, reason and optional evidence):**

| Template                                             | Debit                                     | Credit                                    | Notes                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------- | ----------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `COMMISSION_UNDERCHARGED` / `COMMISSION_OVERCHARGED` | `merchant_payable` / `revenue_commission` | `revenue_commission` / `merchant_payable` | Merchant stream                                                                                                                                                                                                                                                                                                               |
| `MERCHANT_GOODWILL_CREDIT`                           | `expense_merchant_compensation`           | `merchant_payable`                        |                                                                                                                                                                                                                                                                                                                               |
| `COURIER_GOODWILL_CREDIT`                            | `expense_courier_compensation`            | `courier_payable`                         |                                                                                                                                                                                                                                                                                                                               |
| `COURIER_PAY_REDUCTION`                              | `courier_payable`                         | `expense_courier_cost`                    | Disabled until reductions are approved (D-011 session 42: "reductions are later")                                                                                                                                                                                                                                             |
| `COURIER_RECEIVABLE_RECOVERY`                        | `courier_payable`                         | `courier_receivable`                      | D-038; disabled by default                                                                                                                                                                                                                                                                                                    |
| `MERCHANT_RECEIVABLE_WRITE_OFF`                      | (account to be decided)                   | `merchant_receivable`                     | Disabled: no approved expense account (section 12, question 7)                                                                                                                                                                                                                                                                |
| `REVERSAL`                                           | `LedgerService.reverse(transactionId)`    |                                           | Only a posting made by an adjustment (`sourceType` `ledger_adjustment`), never a reversal. Every other posting, settlement-owned ones included, is refused (allow-list); business postings reverse only through their own workflows. Takes the party locks of the original; refused if it would drive a receivable below zero |

Item claims (T-PAYMENT-009, development rules, no accountant review): store at fault, item 10000 with 15% commission: Dr `merchant_payable` 8500, Dr `revenue_commission` 1500 / Cr `refunds_payable` 10000. Platform at fault or goodwill: Dr `expense_customer_refunds` / Cr `refunds_payable`. Not proved: no entry. A store already paid is debited the same way; its next statement carries the debt (N9d pays the customer). No cash is asked of the store automatically.

### 3.2 Merchant-courier cash (N6): coordination with T-DELIVERY-011

- R2 added the rule and tests. **Wired by T-DELIVERY-011** (ADR-0041): the delivered transaction (also "delivered later by support") uses N6 when the store leg delivered and N1 when the platform leg did. Online orders of those branches are refused unless the market allows them (D-056, section 3.3).
- When C + ρ < 0 (zero commission and a rounding loss), the rule posts Cr `merchant_payable` |C + ρ| instead of a negative receivable.
- The platform never records the merchant courier's cash custody (D-012). The ledger reports already note that the chart has no merchant custody account.

### 3.3 Online completion with a merchant courier (P3m)

P3 assumes a platform courier. With a merchant courier, the platform still holds the online money, but F belongs to the merchant.

| #   | Event                                    | Kind / source                        | Debit                                                            | Credit                                                            | Check           |
| --- | ---------------------------------------- | ------------------------------------ | ---------------------------------------------------------------- | ----------------------------------------------------------------- | --------------- |
| P3m | Online order completed, merchant courier | `online.order_completed` / `payment` | `customer_prepayments` 309950; `expense_platform_discount` 15000 | `merchant_payable` 288207 (B − C + F); `revenue_commission` 36743 | 324950 = 324950 |

It shares P3's kind, so one completion posting per payment.

**As built (D-056, development rule; no accountant has approved it).**

- Online payment at a `STORE_ONLY` or `STORE_FIRST_THEN_PLATFORM` branch needs the market policy `payments.online_store_courier` (off by default). Turning it off stops new quotes and orders; placed orders are still delivered and recorded.
- Completion posts P3m when the store's courier delivered and P3 when the platform's did, whatever the order's delivery mode. The store's statement shows B − C + F as payable to it.
- A cancellation or a pre-completion amendment refunds from `customer_prepayments` as for any online order.
- After completion, a refund of the delivery fee on such an order must be in the merchant column. In the platform column it is refused with `ALLOCATION_DELIVERY_FEE_NOT_PLATFORM`, because the platform never had that revenue.
- The store debt limit (D-074) applies to the branch as before.

### 3.4 Timing and atomicity

| Event               | Transaction it posts in                                        | Lock order inside it (existing order first)            |
| ------------------- | -------------------------------------------------------------- | ------------------------------------------------------ |
| N1, N2, N6, P3, P3m | The courier's `delivered` tx                                   | order → delivery → courier (existing) → ledger inserts |
| N3, N4, N5          | Handover, close and review txs (existing)                      | courier cash row → discrepancy                         |
| N7                  | Addition creation (calculated) or approval (manual)            | delivery → addition                                    |
| N8                  | Compensation approval                                          | incident → proposal                                    |
| N9, N9d, N10        | Refund liability and disbursement confirmation (payment S4/S7) | per payment-lifecycle §6.3                             |
| N11                 | Statement approval                                             | statement (section 7.1)                                |
| N12, N13, N14, N18  | Payout outcome transaction                                     | statements (id order) → payout                         |
| N15                 | Collection confirmation                                        | statement → collection                                 |
| N16, N17            | Adjustment approval                                            | adjustment row                                         |

## 4. Settlement statements

### 4.1 State machine

The D-005 settlement states, with two **proposed** additions (D-036):

```mermaid
stateDiagram-v2
  [*] --> DRAFT: run builds it (claims entries, carries remainders)
  DRAFT --> PENDING_APPROVAL: preparer submits (step-up)
  DRAFT --> VOIDED: preparer voids (claims and carries released)
  PENDING_APPROVAL --> DRAFT: approver returns it, reason (approval never recorded)
  PENDING_APPROVAL --> APPROVED: different person approves (step-up), posts N11
  APPROVED --> PAYOUT_PROCESSING: a payout is PROCESSING
  PAYOUT_PROCESSING --> PAID: paid = payable and collected = receivable
  PAYOUT_PROCESSING --> PARTIALLY_PAID: proposed (D-036); some paid, remainder outstanding
  PAYOUT_PROCESSING --> PAYOUT_FAILED: last live payout FAILED (retryable)
  PAYOUT_PROCESSING --> PAYOUT_UNKNOWN: a payout is UNKNOWN
  PAYOUT_UNKNOWN --> PAYOUT_PROCESSING: reconciled
  PAYOUT_FAILED --> PAYOUT_PROCESSING: new payout
  PARTIALLY_PAID --> PAYOUT_PROCESSING: next payout
  APPROVED --> PAID: nothing to pay or collect (net 0)
  APPROVED --> CARRIED_FORWARD: proposed (D-036); remainder rolled into a later statement
  PAYOUT_FAILED --> CARRIED_FORWARD
  PARTIALLY_PAID --> CARRIED_FORWARD
```

- **Status is derived from the counters.** After every payout or collection transition, in the same transaction, the service sets it with this precedence:
  1. `PAID` when payable = paid and receivable = collected;
  2. else `PAYOUT_UNKNOWN` if any payout is UNKNOWN;
  3. else `PAYOUT_PROCESSING` if any payout is PREPARED, APPROVED or PROCESSING;
  4. else `PAYOUT_FAILED` if the latest payout failed;
  5. else `PARTIALLY_PAID` if paid > 0;
  6. else `APPROVED`.

  A trigger refuses any other transition. A PREPARED or APPROVED payout keeps the statement in `PAYOUT_PROCESSING` so that it cannot be carried.

- **No material change after approval.** Lines are immutable from creation. Approval is bound to `content_hash`. A late entry never changes a statement: it goes to the next one. Corrections are adjustments (N16), which a later statement claims.
- **Return vs void.** "Return" (`PENDING_APPROVAL → DRAFT`) is the D-005 "material change" edge: the approver disagrees. Fixing it means voiding and rebuilding, which picks up any correcting adjustment.

### 4.2 Building a statement (one transaction per party)

A **run** (`settlement_runs`) is created by the scheduler or manually (section 4.6). The builder claims the run, lists the parties of the market and stream that have unclaimed entries or a carryable remainder, and for each party runs this transaction:

1. `pg_advisory_xact_lock(hashtextextended('settlement:' || stream || ':' || party_id || ':' || market_id, 0))`.
2. If the party has a `DRAFT` or `PENDING_APPROVAL` statement in this stream, **skip** it and record it on the run. The partial unique index makes this race-proof.
3. `period_start` = the latest `period_end` of the party's non-voided statements in the stream, or `-infinity`. `period_end` = the run cutoff. Skip if `period_start ≥ period_end`.
4. Select the **unclaimed** entries of the party's stream accounts in this market and currency with `occurred_at ≤ cutoff`, ordered by `(occurred_at, entry id)`. Insert one `settlement_entry_claims` row each (`claim_type = PERIOD`). A primary-key conflict aborts the transaction and the run retries the party.
5. **Carries.** For each earlier statement of the party in `APPROVED`, `PARTIALLY_PAID` or `PAYOUT_FAILED` with no live payout (`reserved_minor = 0`) and a non-zero remainder, insert a `settlement_carries` row and a `BROUGHT_FORWARD` line. The remainder is:
   - `payable − paid` (held in `merchant_payable` after normalisation), or
   - `−(receivable − collected)` (held in `merchant_receivable`).

   A statement with a `PREPARED`, `APPROVED`, `PROCESSING` or `UNKNOWN` payout is not carried. It waits.

6. If there are no claims and no carries, write nothing (no empty statements), except for a manual run that asks for one.
7. Insert the line snapshot and the totals (section 6.3), plus `content_hash` = SHA-256 over the canonical lines (line number, type, entry id, code, side, amount, carried-from id).
8. Write the outbox event `settlement.statement_ready`.

**Late commits.** `occurred_at` is the posting transaction's **start** time (`now()`). A delivery transaction that started at 23:59:59 and commits after the builder ran has `occurred_at` before the cutoff but was not visible:

- it stays unclaimed;
- the next statement claims it (its `occurred_at` is earlier than that statement's `period_start`, which is allowed for claims);
- the line shows "posted before this period".

The configurable `generationDelayMinutes` makes this rare. Correctness never depends on it. Integration test R4-T3 proves it.

### 4.3 Statement amounts (signed position: positive = the platform owes the party)

- `period_net_minor` = Σ over claimed lines of the effect on the party:
  - `merchant_payable` and `courier_payable`: Cr +, Dr −;
  - `merchant_receivable` and `courier_receivable`: Dr −, Cr +.
- `brought_forward_minor` = Σ carried remainders.
- `net_minor` = brought forward + period net.
- `payable_minor` = max(net, 0) and `receivable_minor` = max(−net, 0), enforced by a CHECK.

### 4.4 Normalisation at approval (N11)

At approval, the position is moved into one account so that the ledger and the statement agree:

- Let `p` = the statement's attributable `merchant_payable` (Cr − Dr of its claimed lines, plus carried remainders held there).
- Let `r` = its attributable `merchant_receivable` (Dr − Cr, plus carried remainders held there).

| Case              | Lines                                                        |
| ----------------- | ------------------------------------------------------------ |
| net ≥ 0 and r > 0 | Dr `merchant_payable` r / Cr `merchant_receivable` r         |
| net ≥ 0 and r < 0 | Dr `merchant_receivable` \|r\| / Cr `merchant_payable` \|r\| |
| net < 0 and p > 0 | Dr `merchant_payable` p / Cr `merchant_receivable` p         |
| net < 0 and p < 0 | Dr `merchant_receivable` \|p\| / Cr `merchant_payable` \|p\| |
| otherwise         | no posting                                                   |

- The posting's entries are claimed by the same statement (`claim_type = OWN_POSTING`), so they never reach another statement.
- The courier earnings stream has a single account (unless D-038), so it needs no normalisation.
- A negative courier position (only possible after an approved reduction) is carried. It is **never** collected automatically (D-012).

### 4.5 Worked example (merchant M, platform courier, weekly)

| Step                                                                                | Ledger (merchant_payable of M)       | Statement                                                                                                                          |
| ----------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Week 1: order A delivered (N1) + compensation (N8)                                  | Cr 208207, Cr 25000 → balance 233207 | S1 claims both: period net 233207, payable 233207. Approved; no normalisation (no receivable)                                      |
| Payout X1 150000 prepared, approved, confirmed (N12)                                | Dr 150000 → 83207                    | S1 paid 150000 → `PARTIALLY_PAID`                                                                                                  |
| Week 2: order C delivered (N1 Cr 208207); refund of order A's line L2 (N9 Dr 98210) | → 193204                             | S2: claims Cr 208207 and Dr 98210 (period net 109997); carries S1's 83207 (S1 → `CARRIED_FORWARD` when S2 is approved); net 193204 |
| Payout X2 193204 confirmed                                                          | Dr 193204 → 0                        | S2 `PAID`                                                                                                                          |

**Reconciliation invariant** (`SettlementInvariantService`; the nightly job of section 7.4 is not built), per party, market and stream:

- **L** = the party's signed ledger position over the stream accounts. Merchant: `merchant_payable` (Cr − Dr) − `merchant_receivable` (Dr − Cr). Courier earnings: `courier_payable` (Cr − Dr), minus `courier_receivable` (Dr − Cr) only under D-038.
- **Open statements** are non-voided statements that are not yet carried by an _approved_ carrier. A source whose carrier is still a draft counts here. Each counts its signed outstanding: `net − paid + collected`.
- **Drafts** (`DRAFT`, `PENDING_APPROVAL`) count `period_net_minor` only, never their brought-forward (it is still counted on its source).
- **Unclaimed** entries count their signed effect.

**L = Σ open outstanding + Σ draft period nets + Σ unclaimed effects.** In addition, for every statement, Σ effects of its `PERIOD` claims = `period_net_minor`, and its lines match its claims one to one.

- After X1: L 83207 = S1 outstanding 83207 + 0.
- Before S2: 193204 = 83207 + (208207 − 98210).

If X2 had been UNKNOWN when week 3 was built, S2 would stay in `PAYOUT_UNKNOWN`, uncarried. Week 3 would build S3 from its own entries only.

### 4.6 Schedules and runs

- The policies `settlement.merchant_schedule` and `settlement.courier_schedule` (section 8.1) give a frequency, an anchor and a local cutoff in the policy's `timeZone`.
- **Scheduler.** Every minute, `SettlementScheduler` computes, for each **active** market with a policy, the latest due cutoff ≤ now − `generationDelayMinutes`. It then runs `INSERT … ON CONFLICT DO NOTHING` into `settlement_runs` (`UNIQUE (market_id, stream, cutoff_at)`), which records the policy revision used, and enqueues the build.
- **Clock and DST.** Cutoffs are computed from the IANA zone with integer date arithmetic. A day without the local cutoff time (a DST gap) uses the next valid instant. Yemen has no DST, but GCC markets are configurable.
- **Manual.** `MANUAL` frequency (or any market, on demand) means Finance requests a run with a cutoff ≤ now (`settlements.prepare`, step-up). The same build applies. The exclusion constraint prevents an overlap with a scheduled run.
- **Effective-dated changes.** A schedule change with `effectiveFrom` (T-CONFIG-004) applies to cutoffs after it. Runs already created keep the revision they recorded (DC-004).

- **Waiting before payment (D-074l, T-SETTLEMENT-007).** With `payoutWaitDays` in the current schedule policy, a statement's payout may be prepared, approved, sent and executed only from local midnight of (local date of `period_end` + N days); manual runs follow the same rule. Refusal: `PAYOUT_WAITING_PERIOD`; a provider call that would be early is held. Payouts already sent and collections are not affected. A schedule kept without a waiting time (the Aden command never overwrites one) must be changed through the policy API, because no screen edits schedules yet. A remainder carried into a later statement waits with that statement.

## 5. Payouts and collections

### 5.1 Payout state machine

The order-lifecycle §5 payout states, plus **proposed** edges (D-036): `PREPARED → REJECTED | EXPIRED | CANCELLED`, `APPROVED → CANCELLED` (material change) and `SUCCEEDED → RETURNED` (bank return, evidence only).

```mermaid
stateDiagram-v2
  [*] --> PREPARED: preparer (step-up); statements locked, amount reserved
  PREPARED --> APPROVED: independent approver (step-up), hash re-checked
  PREPARED --> REJECTED: approver, reason (reservation released)
  PREPARED --> EXPIRED: proposalExpiryHours elapsed (released)
  PREPARED --> CANCELLED: preparer or Finance (released)
  APPROVED --> CANCELLED: material change (destination changed or retired) or Finance (released)
  APPROVED --> PROCESSING: provider call requested, or transfer recorded as sent
  PROCESSING --> SUCCEEDED: authoritative confirmation (posts N12/N13)
  PROCESSING --> FAILED: definitive evidence (released)
  PROCESSING --> UNKNOWN: timeout or unclear evidence (reservation kept)
  UNKNOWN --> SUCCEEDED: provider evidence, or second-person evidence
  UNKNOWN --> FAILED: provider evidence, or "not found" four eyes
  SUCCEEDED --> RETURNED: proposed (D-036); bank return evidence, reverse(N12), due again via the next statement
```

- **Preparation.**
  - A payout names a party (market, currency, stream), a **verified destination** and its version, a method, and allocations over approved statements (oldest first by default).
  - Each allocation must be ≤ that statement's `payable − reserved − paid`.
  - It is refused for a statement with a carry row pending, or in `CARRIED_FORWARD`, `PAID` or `VOIDED`.
  - `amount_minor` = Σ allocations, enforced by a deferred trigger.
  - Cash payouts must be a multiple of the market's cash increment (D-043). A remainder stays outstanding and is carried.
- **Approval hash.** SHA-256 over: payout id, party, market, currency, method, amount, allocations (statement id and amount), destination id and version. Approval re-computes it. A different value cancels the payout with `MATERIAL_CHANGE`.
- **Destination changes.** A new destination version, or a retirement, does not touch payouts synchronously (that would lock destination → payouts → statements, against the canonical order). Instead, approval, `mark-sent` and execution re-compute the approval hash and check that the destination version is still the verified one. On a mismatch, that transaction cancels the payout with `MATERIAL_CHANGE` and releases its reservation. A `PROCESSING` payout is already in flight and is reconciled normally.
- **Four eyes.** `approved_by ≠ prepared_by` is checked by user id in the service and by a CHECK. It cannot be bypassed through any role (D-017b).
- **Retry.** A retry is a new payout with a new id and key, possible only once the reservation is released (FAILED or CANCELLED). A payout's UNKNOWN keeps its reservation, so a second payout cannot be over-allocated.

### 5.2 Execution

| Method                         | `APPROVED → PROCESSING`                                                                                  | Outcome                                                                                                                                                                                                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BANK_TRANSFER` (manual)       | `payouts.execute` holder records "sent" with the bank reference (`executed_by`)                          | `SUCCEEDED`: a different person (`confirmed_by ≠ executed_by`, D-039) confirms with evidence (private file id, bank reference). `FAILED`: evidence of rejection. `UNKNOWN`: the executor or confirmer cannot tell (for example, the bank portal timed out) |
| `CASH` (handover at an office) | Executor records the handover started                                                                    | `SUCCEEDED`: confirmer ≠ executor, with the signed receipt as evidence                                                                                                                                                                                     |
| `PROVIDER` (future adapter)    | Transaction writes `payout.execute_requested`. Worker calls `PayoutProvider.initiate` with `payout:<id>` | Provider status or a verified webhook. Timeout → `UNKNOWN`. Declined before acceptance → `FAILED`                                                                                                                                                          |

- **Asked before every send** ([ADR-0043](adr/0043-outgoing-money-hold.md)): the worker reads `status(payout:<id>)` outside a transaction before any `initiate`. What the provider holds is applied without a call; only `NOT_FOUND` is followed by the call; anything else holds the payout, and it is tried again no sooner than the sweep interval. An adapter without `capabilities.status` cannot send.
- **The `PayoutProvider` port** (`settlement/domain/payout-provider.ts`), on the ADR-0031 pattern:
  - `initiate`, `status`, `verifyWebhook`;
  - capability flags;
  - `UNKNOWN` means the provider may have acted.
- **Adapters.** `fake-sandbox-payout` is in-process, deterministic, enabled only by `PAYOUT_PROVIDER=fake-sandbox`, and refused in production. No real adapter is written until a provider's official payout API is verified (D-018a, D-041).
- **Hold on outgoing money ([ADR-0043](adr/0043-outgoing-money-hold.md)).** The worker asks the gate before it marks a provider call. While held nothing is marked or sent; the payout stays `PROCESSING`, is listed in `settlement_payout_held_sends`, and is queued again after the release. One already marked as sent is not called again: reconciliation handles it.
- **Posting on SUCCEEDED** (one transaction):
  - post N12 or N13, one debit line per allocation and one credit to `bank_clearing` or `platform_cash`;
  - claim each debit entry for its statement (`OWN_POSTING`);
  - move the counters (`reserved → paid`);
  - re-derive each statement's status;
  - write the outbox event `payout.succeeded`.
- **Payout fees.** A confirmed fee (from provider data or the bank statement) posts N14 when D-041 says the platform bears it. Otherwise the payout refuses a fee until D-041 is decided.

### 5.3 Reconciliation of PROCESSING and UNKNOWN (never assumed failed)

- **Scope.** `PayoutReconciliationJob` (`SKIP LOCKED` plus a lease) checks provider payouts in `UNKNOWN`, or in `PROCESSING` longer than `processingStaleSeconds`, through `status(payout:<id>)`. The backoff follows `settlement.reconciliation` (section 8.1).
- **Outcomes.**
  - Provider success → `SUCCEEDED`.
  - Definitive failure → `FAILED`.
  - Still pending → `PROCESSING`.
  - Error → stays `UNKNOWN`.
- **Escalation.** After `escalateAfterChecks` or `escalateAfterSeconds`, the payout's case (`settlement_payout_cases`) is escalated to the Finance queue.
- **"Not found at the provider".** This is the only manual path to `FAILED` without provider evidence of failure. It needs:
  - age ≥ `notFoundMinAgeSeconds`;
  - `notFoundConfirmations` checks, each at least 1 h apart;
  - a proposal and a different approver (`payouts.reconcile`, step-up).
- **Manual payouts in UNKNOWN.** They are resolved only by a confirmer with evidence: a bank statement line for `SUCCEEDED`, or a bank rejection or bank statement absence for `FAILED`, after the same minimum age. There is no automatic timeout to FAILED.
- **Partial confirmations.** A provider or bank reports an amount ≠ payout amount → `AMOUNT_MISMATCH` case. Nothing is posted until Finance resolves it with four eyes. A partial success is booked as its own payout split: the original is cancelled and replaced by the confirmed amount.

### 5.4 Collections (a merchant owes the platform)

- **Choice.** A statement with `receivable_minor > 0` is either:
  - carried into the next statement (the default; it nets against later payables), or
  - collected.
- **Collection flow.** Finance records the receipt (`settlement_collections`, `RECORDED`, channel, reference, evidence). A different person confirms it (`CONFIRMED`, step-up). That transaction locks the statement, posts N15, claims N15's `merchant_receivable` entry for the same statement (`OWN_POSTING`, so the next statement never counts it again) and adds to `collected_minor` (CHECK ≤ receivable).
- **Policy.** When to ask a merchant to pay instead of carrying is D-042 (thresholds only; no amount seeded).

### 5.5 Payout destinations

- **Table.** `payout_destinations`: party, market, currency, method, version, status (`PENDING_VERIFICATION`, `VERIFIED`, `REJECTED`, `RETIRED`, and `REVERIFICATION_REQUIRED` after [a bank return](#after-a-bank-return-t-settlement-007-d-052)).
- **Details.** Encrypted details (AES-GCM with `PAYOUT_DETAILS_KEY`, write-only like ADR-0033 credentials) and a masked display (last 4).
- **Four eyes.** Proposed by Finance (or a merchant OWNER through the portal, later) and verified by a different person (`verified_by ≠ proposed_by`).
- **One active per method.** At most one `VERIFIED` destination per (party, market, method): partial unique index.
- **Never in logs.** Pino redaction gets `details`, `accountNumber` and `iban`.

## 6. Data model

All tables use `uuid(7)` ids, `timestamptz(3)`, `BIGINT` minor units, `char(3)` currency with `CHECK (currency ~ '^[A-Z]{3}$')`, and `market_id` FK → `markets` with `onDelete: Restrict`. Hand-written SQL is appended to `--create-only` migrations. Each migration is followed by a drift probe (ADR-0009).

### 6.1 Ledger (R1)

- `ALTER TABLE ledger_transactions ADD COLUMN rule_key text, ADD COLUMN rule_version int`, with `CHECK ((rule_key IS NULL) = (rule_version IS NULL) AND (rule_version IS NULL OR rule_version > 0))`.
  - The immutability triggers are unchanged: the columns are set at insert.
  - Adding nullable columns rewrites nothing.
- `ledger_adjustments` (R8, owner ledger):
  - `template`, `rule_version`, party type and id, `amount_minor > 0`, `reverses_transaction_id` (exactly one of template or reversal);
  - `reason`, `evidence_file_id`;
  - `status` (`PROPOSED`, `APPROVED`, `REJECTED`, `EXPIRED`), `proposed_by`, `approved_by` with `CHECK (approved_by <> proposed_by)`;
  - `approval_hash`, `ledger_transaction_id UNIQUE`, `expires_at`.

  A trigger allows only forward status changes.

### 6.2 Settlement runs

`settlement_runs`:

- `market_id`, `stream` (`text` with `CHECK (stream IN ('MERCHANT','COURIER_EARNINGS'))`, not a Postgres enum, so the `btree_gist` exclusion constraint needs no enum operator class), `cutoff_at`, `trigger` (`SCHEDULED`, `MANUAL`);
- `policy_revision_id` (nullable for manual), `requested_by`;
- `status` (`PENDING`, `BUILDING`, `DONE`, `FAILED`), `lease_until`;
- `statement_count`, `skipped` (jsonb: party ids with an open draft);
- `UNIQUE (market_id, stream, cutoff_at)`.

### 6.3 `settlement_statements`

| Column                                                                                       | Notes                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run_id`, `stream`, `party_type` (`MERCHANT`/`COURIER`), `party_id`, `market_id`, `currency` | `CHECK ((stream = 'MERCHANT') = (party_type = 'MERCHANT'))`; the currency must equal the market's (trigger)                                                            |
| `period_start`, `period_end`                                                                 | `period_start` may be `-infinity`; `CHECK (period_start < period_end)`                                                                                                 |
| `status`                                                                                     | Section 4.1 states                                                                                                                                                     |
| `brought_forward_minor`, `period_net_minor`, `net_minor`                                     | Signed; `CHECK (net_minor = brought_forward_minor + period_net_minor)`; \|x\| ≤ 10^15                                                                                  |
| `payable_minor`, `receivable_minor`                                                          | `CHECK (payable_minor = GREATEST(net_minor, 0) AND receivable_minor = GREATEST(-net_minor, 0))`                                                                        |
| `reserved_minor`, `paid_minor`, `collected_minor`                                            | ≥ 0; `CHECK (reserved_minor + paid_minor <= payable_minor)`, `CHECK (collected_minor <= receivable_minor)`; maintained **only** by triggers on payouts and collections |
| `content_hash`, `line_count`                                                                 | Set at insert; immutable                                                                                                                                               |
| `submitted_by`, `submitted_at`, `approved_by`, `approved_at`, `approved_hash`                | `CHECK (approved_by IS NULL OR approved_by <> submitted_by)`; `CHECK (approved_hash IS NULL OR approved_hash = content_hash)`                                          |
| `normalisation_transaction_id`                                                               | Set at approval                                                                                                                                                        |
| `carried_to_statement_id`, `voided_by`, `void_reason`, `returned_reason`                     |                                                                                                                                                                        |
| `version`                                                                                    | Optimistic concurrency for the admin actions                                                                                                                           |

**Constraints and triggers:**

- **No overlap.**

  ```sql
  EXCLUDE USING gist (stream WITH =, party_id WITH =, market_id WITH =,
                      tstzrange(period_start, period_end, '(]') WITH &&)
    WHERE (status <> 'VOIDED')
  ```

  It needs `CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA extensions` (migration R4; the migration role already creates `postgis` and `pg_trgm` there).

- **One open draft:** `UNIQUE (stream, party_id, market_id) WHERE status IN ('DRAFT','PENDING_APPROVAL')`.
- **Transition trigger.** `BEFORE UPDATE`:
  - only the section 4.1 edges;
  - only the columns that belong to that edge change;
  - amounts, hash, period and party never change;
  - counters change only when the session variable `settlement.counter_update` is set by the counter triggers. Application code cannot set it directly: the variable is checked together with `pg_trigger_depth() > 1`.
- **No deletes:** a `BEFORE DELETE/TRUNCATE` trigger blocks them. The runtime role has no DELETE.

### 6.4 `settlement_statement_lines` (immutable snapshot)

- **Columns:**
  - `statement_id`, `line_no`, `line_type` (`ENTRY`, `BROUGHT_FORWARD`);
  - `ledger_entry_id`, `ledger_transaction_id`, `occurred_at`, `kind`, `source_type`, `source_id`, `order_id` (from metadata, nullable);
  - `account_code`, `side`, `amount_minor > 0`, `effect_minor` (signed);
  - `carried_from_statement_id`.
- **Constraints:**
  - `UNIQUE (statement_id, line_no)`;
  - `CHECK ((line_type = 'ENTRY') = (ledger_entry_id IS NOT NULL))`;
  - `CHECK ((line_type = 'BROUGHT_FORWARD') = (carried_from_statement_id IS NOT NULL))`.
- **Immutable:** triggers block UPDATE, DELETE and TRUNCATE. The runtime role has SELECT and INSERT only.

### 6.5 Allocation tables (the duplicate barrier)

| Table                                                                                              | Key                                            | Insert trigger checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Delete                                                                                                      |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `settlement_entry_claims` (`ledger_entry_id`, `statement_id`, `claim_type` `PERIOD`/`OWN_POSTING`) | **PK `ledger_entry_id`** (FK `ledger_entries`) | The entry's account has the statement's owner id, a code in the stream's codes, and the same market and currency. `PERIOD`: statement is `DRAFT` and entry `occurred_at ≤ period_end`. `OWN_POSTING`: the entry's transaction kind is `settlement.normalised`, `payout.settled` or `settlement.collection_received`, and its source is this statement, one of its payouts or one of its collections. A **reversal** of `payout.settled` (a bank return) is **not** claimed here: it stays unclaimed and the next statement takes it as a `PERIOD` line | Only while the statement's status is `VOIDED` (the void transaction updates the status first, then deletes) |
| `settlement_carries` (`from_statement_id`, `to_statement_id`, `amount_minor` signed ≠ 0)           | **PK `from_statement_id`**                     | `from` belongs to the same party, stream, market and currency, is in `APPROVED`/`PARTIALLY_PAID`/`PAYOUT_FAILED`, has `reserved_minor = 0`, and the amount equals its remainder. `to` is `DRAFT`                                                                                                                                                                                                                                                                                                                                                       | Only when `to` is `VOIDED`                                                                                  |
| `settlement_payout_allocations` (`payout_id`, `statement_id`, `amount_minor > 0`)                  | PK (`payout_id`, `statement_id`)               | Statement payable side, same party, market and currency, no pending carry row; deferred check Σ = payout amount                                                                                                                                                                                                                                                                                                                                                                                                                                        | Never                                                                                                       |

**Counter triggers.**

- `AFTER INSERT` on allocations adds to `reserved_minor`.
- `AFTER UPDATE OF status` on `settlement_payouts`:
  - a release (to `REJECTED`, `EXPIRED`, `CANCELLED`, `FAILED`) subtracts from reserved;
  - `SUCCEEDED` moves reserved to paid;
  - `RETURNED` changes no counter (the returned amount is due again through the next statement, see section 5.1).
- **Lock order for every payout transition** (insert, approve, cancel, expire, execute, outcome, return): first the payout's allocated statements by id ascending, then the payout. The counter trigger updates statements, so taking the payout first would invert the order (the same lesson as payment-lifecycle §12a item 3).
- The statement CHECKs then fail any over-allocation, **even if the service has a bug**.
- `settlement_carries` insert blocks payouts on its source: the allocation trigger checks that no carry row exists. Once the carrying statement is approved, the source is `CARRIED_FORWARD`, which refuses allocations by status.

### 6.6 `settlement_payouts`

| Column                                                                                  | Notes                                                                                             |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `party_type`, `party_id`, `market_id`, `currency`, `stream`                             | Must match every allocated statement (trigger)                                                    |
| `amount_minor`                                                                          | > 0, ≤ 10^15                                                                                      |
| `method` (`BANK_TRANSFER`, `CASH`, `PROVIDER`), `destination_id`, `destination_version` | FK to `payout_destinations`; the destination is `VERIFIED` at prepare and approve (service)       |
| `status`                                                                                | Section 5.1; forward-only trigger                                                                 |
| `approval_hash`                                                                         | Set at prepare                                                                                    |
| `prepared_by`, `approved_by`, `executed_by`, `confirmed_by`                             | `CHECK (approved_by <> prepared_by)`, `CHECK (confirmed_by <> executed_by)` (D-039)               |
| `expires_at`, `processing_at`, `outcome_at`, `unknown_since`                            |                                                                                                   |
| `idempotency_key`                                                                       | `UNIQUE`, `'payout:'                                                                              |     | id` |
| `provider_config_id`, `provider_ref`                                                    | `UNIQUE (provider_config_id, provider_ref) WHERE provider_ref IS NOT NULL`                        |
| `external_reference`, `evidence_file_id`, `failure_code`                                | Evidence is required for manual `SUCCEEDED`, `FAILED` and `RETURNED` (CHECK by status)            |
| `fee_minor`, `fee_bearer`                                                               | ≥ 0; `fee_bearer` is only `PLATFORM` until D-041                                                  |
| `ledger_transaction_id`                                                                 | `UNIQUE`; NOT NULL iff status ∈ (`SUCCEEDED`, `RETURNED`)                                         |
| `retry_of_payout_id`                                                                    | `UNIQUE` (a failed payout is retried by at most one direct successor; more need a fresh proposal) |

`settlement_payout_cases` mirrors `payment_reconciliation_cases`:

- `payout_id`, `kind` (`UNKNOWN_OUTCOME`, `PROCESSING_STALE`, `AMOUNT_MISMATCH`, `NOT_FOUND_PROPOSED`, `RETURN_REPORTED`);
- `status`, `checks`, `next_check_at`, `lease_until`;
- `proposed_by`, `approved_by` with `CHECK (approved_by <> proposed_by)`;
- `resolution`, `evidence_file_id`.

`UNIQUE (payout_id, kind) WHERE status = 'OPEN'`.

### 6.7 Other tables

- `settlement_collections`:
  - `statement_id`, `amount_minor > 0`, `channel` (`BANK_TRANSFER`, `CASH`), `external_reference`, `evidence_file_id`;
  - `status` (`RECORDED`, `CONFIRMED`, `REJECTED`), `recorded_by`, `confirmed_by` with `CHECK (confirmed_by <> recorded_by)`;
  - `ledger_transaction_id UNIQUE`.

  A counter trigger keeps `collected_minor` up to date.

- `payout_destinations`: section 5.5. `UNIQUE (party_type, party_id, market_id, method) WHERE status = 'VERIFIED'`, and `CHECK (verified_by <> proposed_by)`.

**Database roles (ADR-0007).** The runtime role gets SELECT, INSERT and UPDATE on the state tables, SELECT and INSERT on the snapshot tables, and DELETE only on `settlement_entry_claims` and `settlement_carries` (guarded by triggers).

## 7. Concurrency, idempotency, events and jobs

### 7.1 Lock order

Within settlement:

1. run row (`FOR UPDATE SKIP LOCKED` in the builder);
2. the party advisory lock;
3. statements **by id ascending** (`FOR UPDATE`);
4. payouts by id ascending;
5. the destination (`FOR SHARE`);
6. collections;
7. ledger inserts last.

- Settlement never locks order, delivery, courier or payment rows. The business transactions that post to stream accounts never lock settlement rows. So the two cannot deadlock.
- The claims FK takes `FOR KEY SHARE` on immutable ledger entries, which never conflicts.
- **Every payout transition** locks the allocated statements (id ascending) before the payout, because the counter trigger updates the statements. This includes the expiry job, which locks per payout instead of using one bulk update.
- **Destinations.** A destination change locks only the destination row. A preparer or approver locks statements, then the payout, then reads the destination `FOR SHARE` and checks its version. The two paths never wait on each other in opposite orders. A change that commits after a payout was approved is caught by the hash re-check at the next step (section 5.1).

### 7.2 Idempotency keys

| Where            | Key                                                                                                                        | Lifetime                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Admin mutations  | `Idempotency-Key` header (existing, 72 h)                                                                                  |                                       |
| Scheduled run    | `settlement_runs UNIQUE (market_id, stream, cutoff_at)`                                                                    | Permanent                             |
| Entry allocation | `settlement_entry_claims` PK                                                                                               | Permanent (released only by a void)   |
| Carry            | `settlement_carries` PK                                                                                                    | Permanent (released only by a void)   |
| Provider payout  | `payout:<payoutId>`                                                                                                        | Payout life; no new key after UNKNOWN |
| Payout webhook   | `(provider_config_id, provider_event_id)` UNIQUE, reusing the ADR-0036 inbox pattern                                       | Permanent                             |
| Ledger           | `(source_type, source_id, kind)`; the sources are statement, payout, collection, adjustment, addition and compensation ids | Permanent                             |
| Backfill (D-040) | Same ledger key; reruns are no-ops                                                                                         | Permanent                             |

### 7.3 Outbox events

All events carry minimal payloads (ids only); notifications and realtime follow the ADR-0015 patterns.

| Event                                                                    | Written by                         | Handler                                                                   |
| ------------------------------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------- |
| `settlement.run_requested`                                               | Scheduler, manual run              | `settlement.run-build` (transactional per party, resumable)               |
| `settlement.statement_ready`                                             | Builder                            | Finance in-app notification                                               |
| `settlement.statement_approved`                                          | Approval                           | Party notification (merchant OWNER, courier): statement available         |
| `payout.prepared`, `payout.approved`                                     | Payout transitions                 | Finance queue notifications                                               |
| `payout.execute_requested`                                               | `APPROVED → PROCESSING` (provider) | `settlement.payout-execute` (external: provider call, then an outcome tx) |
| `payout.succeeded`, `payout.failed`, `payout.unknown`, `payout.returned` | Outcome txs                        | Party and Finance notifications                                           |
| `payout.webhook_received`                                                | Payout webhook endpoint (R7)       | `settlement.payout-webhook-apply`                                         |
| `ledger.adjustment_approved`                                             | Adjustment approval                | Audit and Finance notification                                            |

### 7.4 Worker jobs

| Job                                           | Cadence                                                   | Claim                                                                                                                                                                                                     |
| --------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SettlementScheduler`                         | Every 60 s                                                | `INSERT … ON CONFLICT DO NOTHING` on runs                                                                                                                                                                 |
| `SettlementRunBuilder`                        | Outbox plus a sweep of `PENDING` or stale `BUILDING` runs | Run row `SKIP LOCKED` plus lease; per-party advisory lock                                                                                                                                                 |
| `PayoutProposalExpiry`                        | Hourly                                                    | Per payout: lock its statements (id order), then the payout; expire only if still `PREPARED` and `expires_at < now()`                                                                                     |
| `PayoutReconciliationJob`                     | `settlement.reconciliation.sweepSeconds`                  | Case `SKIP LOCKED` plus lease                                                                                                                                                                             |
| `SettlementLedgerReconciliation` (**not built**) | Nightly per market                                        | Read-only. Checks the invariant of section 4.5 (combined signed position) per party and stream. A mismatch opens a case and alerts (metric `settlement_ledger_mismatch_total`). Nothing is auto-corrected |
| `postings:backfill-accruals` (command, D-040) | Once per environment, by an operator                      | Idempotent by ledger key; dry-run first                                                                                                                                                                   |

## 8. Configuration, permissions and gates

### 8.1 Policy keys (ADR-0012 registry; typed zod, revisions, audit, optimistic concurrency, `effectiveFrom`)

| Key                                                           | Scopes           | Permission                | Fields (range)                                                                                                                                                                                                                                                               | Default                                                                                     |
| ------------------------------------------------------------- | ---------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `settlement.merchant_schedule`, `settlement.courier_schedule` | PLATFORM, MARKET | `policies.finance.manage` | `frequency` (`DAILY`/`WEEKLY`/`MONTHLY`/`MANUAL`); `weekday` (1–7, WEEKLY); `dayOfMonth` (1–28, MONTHLY); `cutoffLocalTime` (`HH:mm`); `timeZone` (IANA, **required**, validated with `Intl`); `generationDelayMinutes` (0–1440); `minimumPayoutMinor` (decimal string, ≥ 0); `payoutWaitDays` (0–60, optional) | **None seeded.** Without a policy a market is `MANUAL` only. D-037 proposes the Aden values |
| `settlement.payouts`                                          | PLATFORM, MARKET | `policies.finance.manage` | `methods` ⊆ {`BANK_TRANSFER`, `CASH`, `PROVIDER`}; `proposalExpiryHours` (1–720); `feeBearer` (only `PLATFORM` accepted until D-041); `maxSinglePayoutMinor` (optional)                                                                                                      | methods: none (no payouts until set); 72 h                                                  |
| `settlement.reconciliation`                                   | PLATFORM, MARKET | `policies.finance.manage` | As `payments.reconciliation` (D-033 shape), plus `processingStaleSeconds`                                                                                                                                                                                                    | Same proposals as D-033                                                                     |
| `settlement.courier_receivable_offset`                        | MARKET           | `policies.finance.manage` | `enabled` (D-038 approved: `true` allowed; it only permits a per-case, four-eyes `COURIER_RECEIVABLE_RECOVERY` adjustment, never an automatic deduction)                                                                                                                     | `false`                                                                                     |
| `accounting.office_cash`                                      | MARKET           | `policies.finance.manage` | One flag per flow of section 13; `bankName` (2–100)                                                                                                                                                                                                                          | all `false`                                                                                 |
| `merchant.debt_limit` (D-074)                                 | MARKET, MERCHANT | `policies.finance.manage` | `limit` (money), `warnAtPercent` (1–100, default 80). At or above it, orders the store's own couriers would collect stop ([contract](api-contracts.md#store-debt-limit-d-074))                                                                                              | **None.** Without a limit nothing is refused                                                |
| `ledger.adjustments`                                          | PLATFORM         | `policies.finance.manage` | `proposalExpiryHours`; `enabledTemplates` (refuses templates gated by an open decision: `COURIER_PAY_REDUCTION`, `MERCHANT_RECEIVABLE_WRITE_OFF`; `REVERSAL` is listed here too)                                                                                             | 72 h; the commission and goodwill templates and `REVERSAL`                                  |

The approved Aden schedule (D-037) is set by an operator with `pnpm --filter @dp/api settlement:aden-schedule -- --market <code> [--apply]` ([deployment runbook](runbooks/deploy-vps.md)): a dry run by default, an audited `SYSTEM` change, never run by a migration or at start, and it never overwrites an earlier setting.

Existing keys used: `courier.cash_remittance` (ADR-0017), the pricing and commission rule tables, courier pay rules and addition rules (Finance).

### 8.2 Permissions (engineering choice, reversible; D-017 pattern)

| Permission                                    | Roles                                  | Used for                                                                                                 |
| --------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `settlements.read`                            | SUPER_ADMIN, FINANCE                   | Runs, statements, lines, payouts, cases, CSV                                                             |
| `settlements.prepare`                         | SUPER_ADMIN, FINANCE                   | Manual run, submit, void (step-up)                                                                       |
| `settlements.approve`                         | SUPER_ADMIN, FINANCE                   | Approve or return a statement (≠ submitter, step-up)                                                     |
| `payouts.propose`                             | SUPER_ADMIN, FINANCE                   | Prepare or cancel a payout (step-up)                                                                     |
| `payouts.approve`                             | SUPER_ADMIN, FINANCE                   | Approve or reject (≠ preparer, step-up)                                                                  |
| `payouts.execute`                             | SUPER_ADMIN, FINANCE                   | Record sent; confirm, fail or mark unknown (confirm ≠ executor, step-up); record and confirm collections |
| `payouts.reconcile`                           | SUPER_ADMIN, FINANCE                   | Recheck; propose and approve "not found" and returns (four eyes, step-up)                                |
| `payout_destinations.manage`                  | SUPER_ADMIN, FINANCE                   | Propose, verify (≠ proposer), retire (step-up); masked view only                                         |
| `ledger.adjustments.propose` / `.approve`     | SUPER_ADMIN, FINANCE                   | Templates and reversals (four eyes, step-up)                                                             |
| `accounting.read` (existing)                  | SUPER_ADMIN, FINANCE                   | Posting-rule registry listing                                                                            |
| Merchant portal capability `settlements.view` | Merchant OWNER (membership capability) | The merchant's own statements and payouts, read-only, masked destination                                 |
| `courier.work` (existing)                     | COURIER                                | The courier's own earnings statements and payouts, read-only                                             |

Every route gets authorization-matrix entries (`docs/authorization.md`). Four eyes are checked by user id in the service **and** by CHECK constraints.

**Four-eyes points:**

1. statement submit / approve;
2. payout prepare / approve;
3. manual payout execute / confirm;
4. "not found" and return propose / approve;
5. collection record / confirm;
6. destination propose / verify;
7. adjustment propose / approve.

**Step-up (`@RequireRecentAuth`, ADR-0027)** applies on every mutation above.

### 8.3 Production gates

| Gate                                                                  | Effect                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Environment `SETTLEMENT_PAYOUTS_PRODUCTION_ENABLED` (default `false`) | In production: payouts cannot be sent (cancel stays allowed: no money moves, the reservation is released), collections cannot be confirmed, `PROVIDER` is refused. Statements may still be built for review                               |
| Rule review status                                                    | `PostingService` refuses a `DEVELOPMENT` rule in production **for markets activated after this gate ships**. Market financial activation (T-GEO-011 readiness) fails while any rule used by the market's enabled methods is `DEVELOPMENT` |
| Fixture rows                                                          | Readiness fails if an active market resolves a `fixture = true` pricing, commission, payout or addition rule (pricing already skips fixtures outside development)                                                                         |
| `PAYOUT_PROVIDER=fake-sandbox`                                        | Refused at startup in production                                                                                                                                                                                                          |
| `PAYOUT_DETAILS_KEY`                                                  | Required when any payout method other than `CASH` is enabled                                                                                                                                                                              |

**As built.** The environment flag, the refusal of the fake adapter, the `PAYOUT_DETAILS_KEY` requirement (proposing any destination needs the key, `CASH` included) and the posting gate with its readiness check exist. Fixture rules do not count as market defaults in production.

**The posting gate (D-055).** Every rule declares `productionGate`; a rule without it fails startup, and a unit test pins the side of each rule. With `NODE_ENV=production`:

- `NEEDS_APPROVAL`: a new posting of an unapproved rule fails with `422 POSTING_RULE_NOT_APPROVED` (the rule key in `details`), and its whole business change rolls back, so it can be retried after approval. Replays of rows already written are not refused.
- `ALWAYS_POSTS`: money that has already moved, or the entry that must accompany it: captures, provider fees, refund and payout disbursements, cash in and out, and the refund liabilities that release captured money.
- The gate applies to **every market** in production, not only markets activated after it shipped, which is stricter than the table above.
- Online payment is not offered at checkout, nor accepted when the order is placed, while a completion rule it would need is unapproved (P3, P3m, or both at a store-first branch). Orders already placed are not affected. The readiness item `onlinePaymentRules` says so.
- An entry written in the same transaction as something that has physically happened always posts: cash completion, courier pay, calculated waiting and incident pay. Online completion is the one exception (D-055 names completion).
- The readiness item `postingRules` fails while a rule the market's enabled features would use is unapproved.

Outside production neither check does anything. All rules are `DEVELOPMENT` today, so in production every `NEEDS_APPROVAL` posting is refused.

No code, document or UI claims accounting approval. `ACCOUNTING_APPROVED` is set only by a reviewed commit that cites the approval reference.

### 8.4 API sketch (contracts are finalised by each slice in `api-contracts.md`)

**Admin**, under `/api/v1/admin/settlements`:

- `runs`: list; `POST` manual.
- `statements`: list and filter; detail; `lines` (paged and `.csv`); `submit`, `approve`, `return`, `void` (with `expectedHash` and `version`).
- `payouts`:
  - `POST` with `allocations[]`, `method`, `destinationId`;
  - `approve`, `reject`, `cancel`, `mark-sent`, `confirm`, `report-failed`, `report-unknown`, `recheck`;
  - `not-found` propose and approve; `return` propose and approve.
- `collections`: record and confirm.
- `destinations`: propose, verify, reject, retire.

**Accounting**, under `/api/v1/admin/accounting`:

- `posting-rules`;
- `adjustments` (propose, approve, reject).

**Merchant:** `GET /api/v1/merchant/merchants/:merchantId/settlements` (and `/:id`).

**Finance reports (T-SETTLEMENT-005, built):** `reports/payouts` (checked against the ledger) and `reports/in-flight` under admin settlements, and movements, income summary and financial position under the ledger reports ([contracts](api-contracts.md#finance-reports-t-settlement-005)).

**Courier:** `GET /api/v1/courier/earnings/statements` (and `/:id`).

Errors use stable codes:

- `SETTLEMENT_OPEN_DRAFT_EXISTS`, `SETTLEMENT_HASH_MISMATCH`;
- `FOUR_EYES_REQUIRED`;
- `PAYOUT_OVER_ALLOCATED`, `PAYOUT_DESTINATION_NOT_VERIFIED`, `PAYOUT_MATERIAL_CHANGE`;
- `PAYOUTS_DISABLED`, `PAYOUT_OUTCOME_UNKNOWN`;
- `POSTING_RULE_NOT_APPROVED`.

## 9. Crash and UNKNOWN scenarios

| #   | Scenario                                                                         | Expected outcome                                                                                                                                                                                                                                                                                          |
| --- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X1  | A delivery tx starts before the cutoff and commits after the statement was built | Entry unclaimed. The next statement claims it, with a "posted before this period" marker. The reconciliation invariant holds throughout                                                                                                                                                                   |
| X2  | Two builders (scheduled and manual) for the same party at once                   | Advisory lock serialises them. The second sees the open draft and skips. The PK on claims and the exclusion constraint are the backstop                                                                                                                                                                   |
| X3  | Builder crashes mid-run                                                          | Per-party transactions. Committed parties are done; the run lease expires and the sweep resumes the rest. Parties with an open draft are skipped                                                                                                                                                          |
| X4  | A draft is voided                                                                | Status `VOIDED`, then claims and carries deleted in the same tx. The next build reclaims the entries. The voided snapshot stays for audit                                                                                                                                                                 |
| X5  | Approval tx crashes after the normalisation posting                              | Rolled back together. The retry reposts with the same key (`settlement.normalised` / statement id)                                                                                                                                                                                                        |
| X6  | Two payouts prepared concurrently on one statement                               | Statement row lock serialises them. The second sees the updated `reserved_minor`. If a bug skipped the lock, the CHECK `reserved + paid ≤ payable` fails the second                                                                                                                                       |
| X7  | Destination changed after approval, before execution                             | The destination tx touches no payout. Execution (or `mark-sent`) re-checks the hash, sees the new version, cancels the payout (`MATERIAL_CHANGE`) and releases its reservation. A new proposal is needed                                                                                                  |
| X8  | Crash after `APPROVED → PROCESSING`, before the provider call                    | Outbox redelivery asks `status(payout:<id>)` first. Held by the provider: the answer is applied. `NOT_FOUND`: `initiate(payout:<id>)`. The stale-processing sweep opens a case if nothing happens                                                                                                             |
| X9  | Provider accepted, response lost                                                 | `UNKNOWN`, reservation kept. Reconciliation reads `status(payout:<id>)`. A **new** payout cannot over-allocate. No retry with a new key                                                                                                                                                                   |
| X10 | Provider reports success, then the bank returns the funds days later             | Case `RETURN_REPORTED`. With evidence and four eyes (D-036): `SUCCEEDED → RETURNED` and `reverse(N12)`. The original statement (possibly `PAID` or `CARRIED_FORWARD`) is not touched. The reversal entry stays unclaimed, so the next statement takes it as a period line and the amount is payable again |
| X11 | Manual transfer recorded as sent, confirmer cannot find it                       | Stays `PROCESSING`/`UNKNOWN`. Only evidence moves it. "Not found" needs the minimum age, repeated checks and four eyes. Never auto-failed                                                                                                                                                                 |
| X12 | The same person tries to execute and confirm, or prepare and approve             | `FOUR_EYES_REQUIRED` from the service; CHECK violation if bypassed                                                                                                                                                                                                                                        |
| X13 | An entry from market A claimed by a statement of market B (bug)                  | Claim trigger refuses: account market ≠ statement market. Ledger transactions already never mix markets                                                                                                                                                                                                   |
| X14 | Posting replay after a rule version deploy                                       | The stored or first-recorded version is used. The same lines give `replayed: true`; different lines give `LEDGER_POSTING_CONFLICT` and an alert, never a second posting                                                                                                                                   |
| X15 | Database restored from backup (D-024)                                            | Ledger keys, run uniqueness, claims PK and payout keys prevent re-posting. Payouts that were `PROCESSING`/`UNKNOWN` at the restore point are swept into cases and resolved from provider or bank evidence before any new execution. Restores never re-execute payouts; the hold of ADR-0043 stops provider payouts after a detected restore                                   |
| X16 | A refund (N9) after the merchant was fully paid                                  | `merchant_payable` goes negative. The next statement has a negative net: carried, normalised into `merchant_receivable`, or collected (D-042). No payout is reversed                                                                                                                                      |
| X17 | A cash payout amount not a multiple of the increment                             | Refused at prepare (D-043). The remainder stays outstanding                                                                                                                                                                                                                                               |
| X18 | Production with the payout gate off                                              | Statements build and approve. Payouts stop at `APPROVED` with `PAYOUTS_DISABLED`. No money moves                                                                                                                                                                                                          |
| X19 | Redis down                                                                       | Scheduler and builder are DB-driven (runs, sweeps). Outbox events wait. No settlement state lives in Redis                                                                                                                                                                                                |

## 10. Implementation slices

Each slice is one Sonnet-sized branch under the AGENTS.md Definition of Done, reviewed by an Opus session before merge.

- Integration tests run against real PostgreSQL. Concurrency tests use parallel transactions.
- Migrations are timestamped after `20261214100000`.
- No slice edits P1–P12 builders that the payment slices own. R9 only wraps them.

| Slice                                                                                                 | After                                                                                                          | Parallel with |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------- |
| **R1** Registry, `PostingService`, ledger rule columns, cash builders as v1                           | Payment S1 merged (both touch `payments/application`), T-SETTLEMENT-001 merged (both touch `ledger.module.ts`) | –             |
| **R2** Merchant-courier cash rule (N6)                                                                | R1                                                                                                             | R3, R4, R8    |
| **R3** Addition and compensation postings + gated backfill                                            | R1, **D-040**                                                                                                  | R2, R4, R8    |
| **R4** Settlement module: runs, statements, lines, claims, carries, build, read APIs                  | R1                                                                                                             | R2, R3, R8    |
| **R5** Statement approval (four eyes), normalisation, carry completion, scheduler                     | R4                                                                                                             | R8            |
| **R6** Destinations, payouts (manual), reservations, confirmation, collections                        | R5, **D-039**                                                                                                  | R8            |
| **R7** Payout provider port, fake adapter, execution worker, reconciliation, returns, production gate | R6                                                                                                             | R9            |
| **R8** Adjustments (templates, reversal, four eyes)                                                   | R1                                                                                                             | R2–R7         |
| **R9** Register P1–P12 and P3m in the registry                                                        | R1, payment S6                                                                                                 | R7, R10       |
| **R10** Finance UI (admin web) and merchant/courier statement views                                   | R6 (and R7 for case screens)                                                                                   | R9            |

### R1: Posting-rule registry (T-SETTLEMENT-002)

- **Files:**
  - `ledger/domain/posting-rules/{rule.ts,registry.ts,cash-rules.ts,validate.ts}`;
  - `ledger/application/posting.service.ts`;
  - `ledger.public.ts`;
  - `payments/application/cash-postings.service.ts` and `cash-review.service.ts` (call `PostingService`);
  - delete `payments/domain/cash-postings.ts` builders after the golden tests pass;
  - `presentation/admin-accounting.controller.ts` (`GET posting-rules`);
  - `docs/accounting-review-package.md`.
- **Migration** `…_ledger_rule_version`: two nullable columns and a CHECK.
- **Acceptance:**
  - every existing posting goes through `PostingService` with identical lines (golden);
  - startup validation fails on a broken rule (test with a deliberately invalid registry);
  - replay across a version bump is stable;
  - the registry listing is behind `accounting.read`.
- **Tests:**
  - unit: golden and property tests (fast-check: is it already a devDependency? If not, ADR-0002 entry, minimum-age rule);
  - integration: post plus replay, conflict, rule columns written, the cash suites unchanged and green;
  - authorization matrix.

### R2: Merchant-courier cash rule

- **Files:** `cash-rules.ts`.
- **Tests:** N6, N6′, and the C + ρ < 0 case, as golden and property tests.
- **Acceptance:** the rule is registered but not wired. T-DELIVERY-011 wires it. A test proves N1 and N6 share the key, so a second collection for one payment conflicts.

### R3: Accrual postings (needs D-040)

- **Files:**
  - `delivery/application/courier-additions.service.ts`: post N7 on creation of calculated rows and on approval of manual ones;
  - `compensation.service.ts`: post N8 on approval;
  - `ledger/domain/posting-rules/accrual-rules.ts`;
  - command `postings:backfill-accruals` (`--dry-run`, `--market`).
- **Acceptance:**
  - posting is in the same tx as the approval;
  - rejection posts nothing;
  - backfill is idempotent (run twice → no new rows), dry-run lists the counts, and back-posted rows carry `metadata.backfill = true` and the original approval time;
  - refused in production (gate).
- **Tests:** approval and posting atomicity (rollback test); concurrent double approval posts once; backfill rerun; cross-market isolation (a courier active in two markets gets postings in each addition's market only).

### R4: Settlement foundation (T-SETTLEMENT-004)

- **Files:**
  - a new `modules/settlement` (domain: `statement.ts`, `normalise.ts`, `hash.ts`; application: `statement-builder.service.ts`, `settlement-read.service.ts`; presentation: admin read controller, merchant and courier read controllers);
  - `ledger/application/ledger-settlement-reader.ts` (public port).
- **Migration** `…_settlement_statements`: `btree_gist`; runs, statements, lines, claims, carries; every CHECK, partial unique index, exclusion constraint and trigger in section 6; grants.
- **Acceptance:** a manual run builds correct statements from the ledger; lines and totals equal the claimed entries; immutability is enforced for every role (owner included, for lines); a void releases claims and carries.
- **Tests:**
  - R4-T1: overlap exclusion, raw insert of an overlapping period fails;
  - R4-T2: claim uniqueness with two concurrent builders (one wins, no double claim);
  - R4-T3: late-commit entry (hold a tx open across the build, commit, rebuild → claimed by the next statement);
  - R4-T4: cross-market and cross-currency claim refused by the trigger;
  - R4-T5: update, delete and truncate on lines refused;
  - R4-T6: invariant check;
  - authorization matrix, including merchant membership and courier ownership.

### R5: Approval, normalisation, carry, schedules

**Built.** Choices made while building it (reversible unless stated):

- **Weekday** is ISO: 1 = Monday, so D-037's Saturday is 6.
- **DST:** a wall time in a gap becomes the instant the clock jumps to; a repeated wall time is its first occurrence.
- **Effective dating:** a cutoff is generated only if the schedule revision in force at that instant produced it, so a new or changed schedule never creates an earlier cutoff. Only the latest due cutoff is created after an outage.
- **Net zero:** approval moves the statement on to `PAID`.
- **Return** needs `settlements.approve` and a person other than the submitter.
- **Manual runs** through the API are queued (`settlement.run_requested`) and built by the worker. A `FAILED` run is retried only by its event, not by the sweep.
- **No migration:** the R4 constraints and triggers already cover the R5 transitions.

- **Files:** `statement-approval.service.ts`; `settlement-scheduler.ts`; `run-builder.job.ts`; policy definitions; worker registration.
- **Acceptance:**
  - four eyes plus step-up;
  - N11 posted once in the approval tx;
  - carried statements become `CARRIED_FORWARD` only when the carrier is approved;
  - scheduler is idempotent per cutoff;
  - schedule `effectiveFrom` respected;
  - `timeZone` required.
- **Tests:**
  - approve by the same user refused (service and raw SQL);
  - normalisation: all four cases;
  - carry of positive and negative remainders;
  - void of a carrying draft restores the source;
  - scheduler DST gap and weekly/monthly anchors with fake clocks;
  - two scheduler instances → one run.

### R6: Payouts (manual) and collections (needs D-039)

**Built** (migration `20270102100000_settlement_payouts`, tests `settlement-payouts.int-spec.ts`). Every rule stays `DEVELOPMENT`. Choices made while building it, where this design was silent or in conflict; the safer reading was taken:

- **Statement edges:** `PAYOUT_PROCESSING → APPROVED` was added (the §4.1 precedence needs it when the only payout is cancelled, rejected or expired; the diagram omits it). An `UNKNOWN` change steps through `PAYOUT_PROCESSING`.
- **Locks:** every payout transition takes the party advisory lock, the statements by id, the payout, then the destination `FOR SHARE`.
- **Unknown outcome:** no new payout touches a `PAYOUT_UNKNOWN` statement, even with headroom (service and trigger).
- **Manual failure:** `report-failed` needs a person other than the sender, also from `PROCESSING`. From `UNKNOWN` it also needs the age `settlement.reconciliation.notFoundMinAgeSeconds` since the outcome became unknown (`unknown_since`) (default 172800, the D-033 payments value). That policy has only this field; R7 extends it.
- **Evidence** is a required text reference. `evidence_file_id` exists but no route accepts it: the files module has no private purpose for it yet.
- **Production gate:** `mark-sent` and collection confirmation are refused. Recording the outcome of a payout already sent is not, and `cancel` still works (it moves no money and releases the reservation).
- **Limits:** `minimumPayoutMinor` of the schedule policy and `maxSinglePayoutMinor` are enforced at prepare.
- **Destinations:** details are required for `CASH` too, so proposing any destination needs `PAYOUT_DETAILS_KEY` (stricter than §8.3). That the party exists is not checked against merchants or couriers.
- **Collections** are refused while the statement is being carried, and a statement with a `RECORDED` collection is not carried (builder and trigger).
- **Sending:** `mark-sent` is recorded **before** the transfer or handover is made, so that a payout can no longer be cancelled once money is moving.
- **Cancelling** an `APPROVED` payout needs `payouts.approve` as well.
- **Returns:** R7 added the `SUCCEEDED→RETURNED` edge (four eyes, reversal).
- **Triggers** also require: nothing left to pay, collect or in flight for `PAID`; a verified destination to approve and send; and no settlement posting claimed as a period line.
- **Events:** only the §7.3 payout events are written; no handler sends notifications yet.
- `settlement_payout_cases` was unused until R7.

- **Files:** `payout.service.ts`; `payout-destination.service.ts`; `collection.service.ts`; domain hash and state; controllers; Pino redaction; `PAYOUT_DETAILS_KEY` config.
- **Migration** `…_settlement_payouts`: destinations, payouts, allocations, collections, cases, counter triggers.
- **Ledger API need:** `LedgerService.post` (through `PostingService`) must return the created entry ids in line order, so each per-allocation payout line can be claimed for its statement. Add it in R1 if it is missing.
- **Acceptance:**
  - reservation enforced in the DB;
  - UNKNOWN keeps the reservation;
  - SUCCEEDED posts N12/N13 with per-allocation lines claimed by their statements;
  - collections post N15;
  - production gate refuses execution;
  - destination change cancels approved payouts.
- **Tests:**
  - concurrency: two payouts exhausting one statement, and a raw-SQL over-allocation that fails the CHECK;
  - four-eyes (prepare/approve, execute/confirm, record/confirm, propose/verify);
  - material change;
  - expiry;
  - UNKNOWN: no retry possible until FAILED;
  - partial payout and carry of the remainder (section 4.5 example end to end);
  - cross-market isolation;
  - the encrypted details are never returned or logged.

### R7: Provider port, execution, reconciliation

- **Files:** `payout-provider.ts`; `fake-sandbox-payout.adapter.ts`; the execute handler; `PayoutReconciliationJob`; the payout webhook inbox (reuse the ADR-0036 S3 pattern); returns (D-036); N14.
- **Acceptance:** the crash scenarios X8–X11 and X15 are covered; "not found" needs age, confirmations and four eyes; `PROVIDER` is refused in production and the fake is refused at startup.
- **Tests:** a fault-injecting fake (timeout after acceptance, duplicate webhook, late success after UNKNOWN, amount mismatch); a return reversal restores the outstanding.

**R7 built** (migration `20270106100000_settlement_payout_provider`; evidence `settlement-payout-provider.int-spec.ts`, 17 tests). Deviations from the design above, each deliberate:

- **Provider identity** is `provider_key` (`fake-sandbox`), not a provider-config table; the webhook inbox is unique on (`provider_key`, `provider_event_id`); the secret is env `PAYOUT_WEBHOOK_SECRET` until one is stored in [the provider account](#provider-accounts-t-settlement-007), the timestamp tolerance is `payments.webhooks`.
- **Call mark:** `provider_call_at` is committed before `initiate`. Before it, a changed destination or terms cancels the payout at execution (`PROCESSING→CANCELLED`, DB-guarded); after it a payout is never cancelled, only reconciled.
- **RETURNED changes no counter** (design §6.5, X10). The reversal entry stays unclaimed and the next statement takes it as a period line, so the amount is due again. `reverse(payout.settled)` is allowed; R8 must not forbid it in the database.
- **Cases:** escalation is the column `escalated_at`, not a status. `AMOUNT_MISMATCH` and `CONTRADICTORY_EVIDENCE` cases post nothing and have no resolution route yet (open). `recheck` only makes the case due; the job reads the provider.
- **"Not found"** needs `providerCallAt` age ≥ `notFoundMinAgeSeconds`, `notFoundConfirmations` answers at least an hour apart, a proposal, and an approver who is neither the proposer nor the sender (`payouts.reconcile`).
- **Fee (N14):** one fee per payout, at most the payout amount, never for cash, recorded by a person other than the sender (service and CHECK) or taken from the provider's confirmed report (an unusable provider fee is left out and opens a case); no claim. A cash payout is never returned (service and DB guard). `payout.settled.provider` credits `bank_clearing` (accounting question: a separate provider clearing account?).
- **Evidence read:** `GET /payouts/:id/return-evidence` returns an audited 5-minute link to the private `PAYOUT_EVIDENCE` file (`payouts.reconcile`; no behavioural test yet, it needs SeaweedFS).
- **Not built:** the T-GEO-011 rule-status readiness check; a webhook sweeper (the outbox gives durability). `PROVIDER` is allowed in the policy but `prepare` refuses it in production and without `PAYOUT_PROVIDER=fake-sandbox`; startup refuses the fake in production.

### After a bank return (T-SETTLEMENT-007, D-052)

D-052 is approved as a development rule (owner, 2026-12-30, D-173): a returned account is verified again before the next payout. The policy `settlement.destination_after_return` (`requireReverification`, platform or market) keeps the choice; its default is `true`, and `false` leaves the account verified. Migration `20270223100000_payout_followups`; evidence `settlement-payout-followups.int-spec.ts`.

Unless it is `false` for the payout's market, approving a return also does this, in the same transaction:

- The payout's destination moves `VERIFIED → REVERIFICATION_REQUIRED` and records the returned payout. So does any other verified destination of the same party and market that names the same account (IBAN or account number); one whose details cannot be read is marked too.
- Preparing, approving, executing and `mark-sent` are refused with `PAYOUT_DESTINATION_REVERIFICATION_REQUIRED`. The payout stays as it is, so it can continue after the account is verified again.
- Finance verifies it again with `POST /destinations/:id/verify`: the same permission, recent sign-in, and not the person who proposed it. Or retires it and records a new version.
- The return takes the destination slot locks before the payout lock, in the order prepare and verify use, so it cannot interleave with them.

Limits:

- A transfer already sent, or a provider call already made, cannot be stopped. A provider payout that was queued but not yet called is cancelled by the existing changed-destination rule; one already called becomes `UNKNOWN` and is not sent again.
- A replayed return changes nothing. Turning the policy off later does not clear a mark already made.
- The database allows `REVERIFICATION_REQUIRED` only for a party with a returned payout, and back to `VERIFIED` only with a new verification time.

### Provider accounts (T-SETTLEMENT-007)

`payout_provider_accounts` holds one row per provider key, following the payment registry ([ADR-0033](adr/0033-stripe-test-mode-and-provider-registry.md)): the webhook signing secret is encrypted under `COMMUNICATION_CREDENTIALS_KEY`, written but never returned, logged or audited.

- **Without a row**, `PAYOUT_WEBHOOK_SECRET` is used, so existing environments keep working. Once a secret is stored, the variable is no longer read for that provider, even if the stored value cannot be decrypted.
- **Rotation:** `PUT /admin/settlements/payout-providers/:providerKey/webhook-secret` with `overlapHours` (0 to 168) and `expectedVersion`. During the overlap, webhooks signed with the previous secret are accepted. On the first rotation the previous secret is the environment one. A second rotation during an overlap drops the oldest secret.
- **Ending the overlap early:** `DELETE …/previous-webhook-secret`.
- Changes need `payments.providers.manage` and a recent sign-in, and are audited without the secret. There is no console screen.
- Only the fake sandbox exists. This adds no real provider and no production payouts. Provider accounting (D-050) is unchanged.

### R8: Adjustments (built, session 51)

**As built (deviations and details):**

- The claim path needed no settlement code: an approved adjustment's entries on `merchant_payable`, `merchant_receivable` and `courier_payable` are ordinary unclaimed ledger entries, taken as `PERIOD` lines by the party's next statement. The `courier_receivable` entry of a recovery is in no stream (`STREAM_SPECS`), by design.
- `REVERSAL` is listed in `enabledTemplates` (default on) so the policy can switch manual reversals off.
- **Review repairs (Opus):** (M1) reversal is an allow-list: only `sourceType = 'ledger_adjustment'` postings that are not reversals; refund, cash-discrepancy, courier-accrual, payment and settlement postings are refused (`ADJUSTMENT_NOT_REVERSIBLE`; settlement/payout keep `ADJUSTMENT_SETTLEMENT_OWNED`). (M2) a reversal locks every merchant/courier owner of the original (sorted) before the reversal lock, the same locks the adjustment took, and is refused with `ADJUSTMENT_REVERSAL_NEGATIVE_RECEIVABLE` if it would drive a receivable below 0. (M3) `COURIER_RECEIVABLE_RECOVERY` is capped under the party lock by min(receivable, unclaimed `courier_payable` net, via `LedgerSettlementReader.unclaimedEntries`), minus other live proposals (`expiresAt > now`; an expired but unswept proposal does not count); the earnings cap is `ADJUSTMENT_ABOVE_EARNINGS`. (Minor) party market checks go through `MerchantQueries.merchantMarket` and a `CourierDirectory` port registered by the delivery module; evidence has its own purpose `LEDGER_ADJUSTMENT_EVIDENCE` (proposer's finished private upload, re-checked at approval); fields that do not fit the kind are refused (`ADJUSTMENT_TERMS_MISMATCH`); the approval trigger requires the named posting to be this adjustment's own; `reject_reason` length and `expires_at > created_at` CHECKs.
- **Residual race (documented, not closed):** approval is not refused while the courier has an open DRAFT statement that already read the earnings. Ledger cannot ask the settlement module without a module cycle; the earnings cap reads unclaimed entries at approval, so a statement that claims them first leaves the recovery capped by what is still unclaimed, but a DRAFT built before the recovery posts will be rebuilt on its next read. Close it with a settlement-side check when R7 and R8 are combined.
- A rejection is a decision too: `rejected_by <> proposed_by` (CHECK).
- `ledger_adjustments.amount_minor` of a reversal is the sum of the original's debit lines (information only; `party_*` are null).
- Courier recovery cap: the open proposals count against the courier's receivable when proposing; the books are re-read under a party advisory lock (`ledger.adjustment:COURIER:<id>:<market>`) at approval.
- Evidence: `evidence_file_id` is validated as a finished private `REFUND_EVIDENCE` upload of the proposer. A dedicated file purpose is an open question.
- Expiry: an approval after `expires_at` is refused; the hourly worker job (`AdjustmentExpiryJob`, in `LedgerWorkerModule`) closes the row.

- **Files:** `ledger/domain/posting-rules/adjustment-rules.ts`; `ledger/application/adjustment.service.ts`; the controller; the policy `ledger.adjustments`.
- **Acceptance:** only enabled templates; four eyes plus step-up; a reversal of a settlement-owned posting refused; an approved adjustment is claimed by the next statement.
- **Tests:** a disabled template refused; the same user refused; a double approval posts once; a reversal of a reversal refused (existing trigger).

### R9: Online rules in the registry

- **Files:** wrap the payment slices' P1–P12 builders as rules (same kinds and sources); add P3m.
- **Acceptance:** golden tests per P-row; no change to payment code paths except the call site.
- **Built (session 52):** P1, P2, P3 (and P8b), P12 and P3m are in `online-rules.ts`; P4–P11 were already rules. P6 posts nothing and P7 is `LedgerService.reverse`. `OnlinePostingsService` calls `PostingService.record`. P3m and P12 are registered but not wired (see TASKS.md T-SETTLEMENT-002).

### R10: Finance UI

- **Admin web:** Statements, Payouts, Destinations, Adjustments, Cases pages (ar/en); Playwright journeys (four eyes with two users, partial payout, UNKNOWN case).
- **Merchant web:** read-only statements.
- **Courier app:** earnings statements (Flutter; `dart analyze`, `flutter test`).
- **Built:** admin `finance.*` pages with journeys in `apps/admin-web/tests/e2e/admin-console.spec.ts`, merchant `settlements.$merchantId` routes, courier statements screens (`apps/courier-mobile/test/statements_test.dart`).

**Dependencies on other work:**

- T-SETTLEMENT-001 (reports) should merge before R1 (shared `ledger.module.ts`). R4 reuses its range and cursor helpers.
- Payment S1 must merge before R1 (shared `payments/application`).
- Payment S4/S7 own N9–N10.
- T-DELIVERY-011 owns the N6 wiring.
- T-GEO-011 readiness gets the rule-status check in R7.

## 11. Financial model and snapshot boundaries (T-REQ-005)

| Element                                                                      | Where it is configured (built?)                                                                                                            | Scopes and precedence                                                                                                     | Snapshotted at                                  | Snapshot location                                                                                 |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Commission (percentage or fixed; category; promotional; effective dates)     | `commission_rules` (✅ T-PRICING-004)                                                                                                      | Branch > merchant > delivery area > city > category > market (D-011, session 39); a promotion replaces its own level only | Quote → order creation; recomputed on amendment | `orders` commission columns (rule id, version, strategy, bps or fixed, amount); `order_revisions` |
| Delivery fee (zone, zone pair; distance later)                               | `pricing_rules` (✅ T-PRICING-003/005)                                                                                                     | Branch > merchant > zone pair > service area > city > market (session 41)                                                 | Quote → order creation                          | `orders.delivery_fee_*`; actual fee owner at dispatch (`deliveries.mode`, ownership changes)      |
| Minimum order                                                                | `order.minimum` policy plus branch minimum (✅)                                                                                            | The higher applies (session 41)                                                                                           | Checked at quote and order creation             | Not stored (a gate)                                                                               |
| Discounts (merchant- or platform-funded, one per order) | ✅ T-PROMO-001 (ADR-0048): `promotions`, `promotion_redemptions` | Market policy `promotions.limits` | Larger of offer and code | Order creation; revisions | Order totals and promotion id; `order_items.discount_share_minor` (largest remainder) |
| Cash rounding                                                                | `markets.cash_rounding_minor` (✅)                                                                                                         | Market                                                                                                                    | Order creation                                  | `orders.cash_rounding_minor`                                                                      |
| Courier earnings (fixed, zone, base + distance)                              | `courier_pay_rules` (✅ ADR-0016)                                                                                                          | Zone > city > market                                                                                                      | Offer → acceptance                              | `delivery_assignments` pay snapshot (rule id and version)                                         |
| Courier additions (waiting, failed delivery, return trip, bonus, adjustment) | `courier_addition_rules`, manual rows (✅ T-DELIVERY-012)                                                                                  | Rule scope per ADR-0016                                                                                                   | Calculation or approval                         | `courier_pay_additions` (rule id, version, details)                                               |
| Compensation                                                                 | Manual proposals (✅ T-DELIVERY-014); calculated strategies not built (rates not approved)                                                 | –                                                                                                                         | Approval                                        | `compensation_proposals`                                                                          |
| Settlement schedules                                                         | `settlement.*_schedule` policies (R5)                                                                                                      | Market (effective-dated)                                                                                                  | Run creation                                    | `settlement_runs.policy_revision_id`                                                              |
| Payout method, fee bearer, destination                                       | `settlement.payouts` policy; `payout_destinations` (R6)                                                                                    | Market; party                                                                                                             | Payout preparation                              | `settlement_payouts` (method, destination version, fee bearer, hash)                              |
| Posting rules                                                                | Code registry (R1)                                                                                                                         | –                                                                                                                         | First posting of the event (version)            | `ledger_transactions.rule_key`/`rule_version`                                                     |

**Fixtures.**

- Rule rows carry `fixture = true`. Pricing ignores fixtures outside development.
- Readiness (section 8.3) refuses an active market that resolves one.
- Seeds label every amount "illustrative".
- No value in this document is approved.

**ERP readiness.**

- The ledger is the operational sub-ledger. Its stable account codes (ADR-0034 catalogue) map to ERP accounts through a future `erp_account_map (market_id, code, erp_account, valid_from)`.
- An export is incremental by `(occurred_at, id)` with a cursor table, `UNIQUE (export_target, ledger_transaction_id)`. Every row carries source type and id, rule key and version, market, currency and exponent.
- Statements and payouts carry stable ids for ERP vendor-payment matching.
- The general-ledger CSV (ADR-0034) and the T-SETTLEMENT-001 reports are the first interface.
- No ERP is chosen. The map and export are a later task (T-SETTLEMENT-005 follow-up).

**Gaps that T-REQ-005 cannot close by design work:**

1. **Discounts** have their entity (ADR-0048); a market has none until Finance sets `promotions.limits`. Statements are built from the ledger, so a store offer is not a line of its own there (it lowers the merchant payable); the merchant's order view shows it.
2. **No approved values.** The actual values (commission, fees, courier pay, additions, compensation, schedules, cash limits) are owner decisions.
3. **No accounting approval.** Qualified accounting approval of every rule in sections 2.6 and 3 is still required. It is never claimed here.

## 12. Accounting-review questions

These are questions for the qualified accountant and the owner. They extend the [review package](accounting-review-package.md) and the online questions in [payment-lifecycle.md §8](payment-lifecycle.md#8-ledger-posting-matrix-online-flows); they are not decisions.

1. **Merchant-courier orders (N6, P3m).** Is recording only the commission receivable and the platform-discount payable (agent view) right, with the merchant's gross sale off the platform books? This is tied to the open principal-or-agent question.
2. **Rounding with merchant couriers (N6′).** The merchant collects the rounded amount. Is the platform's rounding gain or loss a receivable from or a payable to the merchant, as proposed?
3. **Courier additions classification (N7).** Waiting time, return trip, bonus and positive adjustments → `expense_courier_cost`. Failed-delivery pay → `expense_courier_compensation`. Confirm or reclassify.
4. **Compensation (N8).** Is it an expense when approved, or a provision earlier? Should recovery from a responsible merchant be posted against the expense?
5. **Normalisation (N11).** Is offsetting `merchant_payable` and `merchant_receivable` per statement acceptable as the D-012 "approved settlement rule"? Should it require a merchant agreement clause?
6. **Payout timing.** Is posting only on confirmed payout (no in-transit account) acceptable? Should approved-but-unpaid amounts be disclosed separately in reports?
7. **Merchant receivable write-off.** There is no bad-debt expense account. Which account, and what approval?
8. **Courier receivables.** Should approved courier shortages be presented net of courier payables (D-038)?
9. **Payout fees (N14).** Platform expense vs deduction from the payee (D-041); fees on returned payouts.
10. **Cash refund and cash payout rounding (D-043).** Is the platform's rounding loss on cash disbursements booked to `cash_rounding_result`?
11. **Back-posted accruals (D-040).** Are approvals from earlier periods posted with today's date and a reference to the original approval time (proposed), or is a prior-period adjustment needed?
12. **Statement cut-off.** A late-committed entry is reported in the next statement. Is that acceptable for merchant agreements, or must each statement show it as a prior-period line (as proposed)?

## 13. Office and courier cash (T-SETTLEMENT-008)

Built to D-173 (development rules the owner approved on 2026-12-30). **No accountant has reviewed or
approved them.** Every record is one row of `office_cash_records`, made by one person and decided by
another; a reversal is a new record that posts reversing entries. Each flow is off by default per
market (`accounting.office_cash`, scope MARKET, `policies.finance.manage`; `bankName` is the
market's bank, none is hard-coded) and, in production, refused unless
`OFFICE_CASH_PRODUCTION_ENABLED=true` (`OFFICE_CASH_NOT_APPROVED`).

### 13.1 Records and posting rules (all `office.*`, version 1, source `office_cash_record`)

| Record | Posted when | Debit | Credit |
|---|---|---|---|
| `BANK_DEPOSIT` (D-173a) | recorded | `cash_in_transit` | `platform_cash` |
| …its confirmation, with bank evidence | confirmed | `bank_clearing` (counted), `platform_cash` (handed back), `office_cash_suspense` (the rest) | `cash_in_transit` |
| `OFFICE_COUNT` short (D-173b) | confirmed | `office_cash_suspense` | `platform_cash` |
| `OFFICE_COUNT` over (D-173c) | confirmed | `platform_cash` | `office_overage_held` |
| `SHORTAGE_RESOLUTION` loss | confirmed | `expense_cash_loss` | `office_cash_suspense` |
| `SHORTAGE_RESOLUTION` employee debt | confirmed | `employee_receivable` (the person) | `office_cash_suspense` |
| `OVERAGE_RETURN` | confirmed | `office_overage_held` | `platform_cash` |
| `DEBT_REPAYMENT` (D-173d) | confirmed | `platform_cash` | `courier_receivable` |
| `SHORTAGE_PAYMENT` (D-173e) | confirmed | `platform_cash` | `cash_remittance_suspense` or `cash_collection_suspense` |
| `EXTRA_CASH` (D-173f) | confirmed | `platform_cash` | `courier_extra_cash_held` |
| `EXTRA_CASH_RETURN` | confirmed | `courier_extra_cash_held` | `platform_cash` |
| `COMPANY_TRANSFER` out (D-173g) | confirmed | `company_books_account` | `platform_cash` or `bank_clearing` |
| `COMPANY_TRANSFER` in | confirmed | `platform_cash` or `bank_clearing` | `company_books_account` |
| `BANK_CHARGE` (D-173h) | confirmed | `expense_bank_charges` | `bank_clearing` |

`company_books_account` is equity; an employee debt is recorded and **not collected** (how is not
decided). A confirmed tip is not posted (D-074g). Unclaimed money stays held (legal advice pending).

### 13.2 Rules that hold for every record

- Two different people, never the courier or employee the record is about (service and CHECK).
- A record is `PROPOSED` then `CONFIRMED` or `REJECTED`, once; never deleted (trigger). A bank
  deposit cannot be rejected: the money already left. A count is confirmed only while the books are
  as they were when it was made (`OFFICE_COUNT_STALE`).
- No posting takes an asset or held-money account below zero; checked in the same transaction under
  the market's office cash lock. In a market with any flow on, **every** posting that credits
  `platform_cash` (cash payouts and cash refunds too) needs that much cash in the books.
- Lock order: courier cash, that courier's books, the market's office cash, the record row.
- While missing cash is waiting for confirmation, the discrepancy review waits
  (`CASH_PAYMENT_PENDING`); the review then covers only the rest.
- A record with something built on it cannot be reversed until that is undone.

### 13.3 What may move to the company books (D-173g)

```
limit = max(0, min(money − owed, result − transferredOut − notThere))
money          = platform_cash + bank_clearing
owed           = every LIABILITY account balance that is owed, added up account by account (no netting)
result         = all revenue − all expense, to date
transferredOut = confirmed, not reversed, transfers out
notThere       = merchant_receivable + courier_receivable + employee_receivable
                 + cash_collection_suspense + cash_remittance_suspense + office_cash_suspense
```

The cautious side everywhere: cash in transit, cash couriers still hold and money at a payment
provider do not count as money; a transfer in never raises the earnings; receivables and suspense
are taken off the earnings. The limit is checked when a transfer out is recorded and again when it
is confirmed. **Not in the formula:** obligations the books do not hold yet (pay or refunds not
accrued, taxes, outside bills).

