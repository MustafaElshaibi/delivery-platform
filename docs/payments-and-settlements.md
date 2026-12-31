# Payments, cash custody, ledger, and settlements

> **Status (session 10):**
> - **Approved:** D-003/D-003a (money), D-004 (markets), D-012 (custody models, discrepancies, posting principles), D-013 (ledger), D-017b (four-eyes payouts), D-018 (cash-first, provider interfaces, sandbox), D-024 (recovery must not duplicate money movements).
> - **Development posting rules** below are approved for implementation and tests. The **final chart of accounts, classification, compensation policies and settlement procedures need qualified accounting review before real-money production use** (D-013 condition).
> - **Deferred:** real online provider (D-018a). Commission rates, fees, payout rates and cash limits are configuration with no approved values.
> - **T-REQ-005 (2026-12-11):** the commission, fee and settlement model is reflected here and in [`pricing-and-inventory.md`](pricing-and-inventory.md#financial-model-d-011-d-012-d-013-t-req-005). Posting rules, statements and payouts are described in [`settlement-lifecycle.md`](settlement-lifecycle.md) ([ADR-0038](adr/0038-posting-rules-settlements-and-payouts.md)). The **qualified accounting review is still outstanding**; nothing here claims it.
> - **Built:** cash custody, the posting-rule registry, settlement statements, manual payouts and a fake payout provider, and online card payments for the test environment only. No real provider takes or sends money.
>
> Sources: plan §8.8, §8.9, §10.4, §10.5, §14.4, §15. Ledger engine: [ADR-0009](adr/0009-ledger.md).

## 1. Payment methods

| Method | MVP | Notes |
|---|---|---|
| Cash on delivery | ✅ launch | Who collects depends on the delivery mode (D-014) |
| Online (card; wallets later) | Test money only | `PaymentProvider` port with the `fake-sandbox` and Stripe test-mode adapters. A market can switch `card` on only in tests and on staging (policy `payment.methods`, D-174); the customer app then offers it (T-PAYMENT-010). Real payments stay disabled until D-018a. No manual wallet transfers or screenshot verification as a production method. |

Provider rules: verified webhook signatures, de-duplication by provider event id, forward-only state, `UNKNOWN` outcomes reconciled by a job that queries the provider, refunds as separate records (state machines in [`order-lifecycle.md`](order-lifecycle.md#3-payments-owner-payments)).

### Provider port (T-PAYMENT-002, ADR-0031)

The payments module now has a typed provider port and capability flags for initiate, authorize, capture, status, void, full/partial refund, webhook verification, reconciliation and settlement information. A mutating request carries an internal attempt ID, `payment-attempt:<id>` idempotency key, `bigint` minor units and currency. `UNKNOWN` means the provider may have acted; reconcile before another attempt. The `fake-sandbox` adapter is in-process and deterministic, supports initiation, status, reconciliation and refunds, and returns `UNSUPPORTED` for authorize, capture, void and webhook verification (test webhooks have their own fake adapter). It is explicitly enabled with `PAYMENT_PROVIDER=fake-sandbox`; startup and the adapter refuse it in production. There are no online payment routes or durable provider attempts yet. The fake is never suitable for real money.

The `stripe` adapter (T-PAYMENT-007, hosted Checkout, cards) is enabled with `PAYMENT_PROVIDER=stripe` and is **test mode only**: it is configured with a `sk_test_` key in the provider registry (SANDBOX), is refused in PRODUCTION mode, and in `NODE_ENV=production` is not registered unless `PAYMENTS_PRODUCTION_ENABLED=true`. It also makes full and partial refunds and verifies webhooks, in test mode. See ADR-0036 addendum.

T-PAYMENT-006 stores provider configurations and ordered method routes by country, market and currency. Configurations start disabled and hold encrypted, write-only credentials. For new attempts, the resolver selects the most specific scope with an enabled adapter supporting the requested capability. Changes require `payments.providers.manage` and recent authentication; reads use `payments.providers.read`. Connection tests are audited and rate limited. Health, webhook and reconciliation statuses are administrative records until operational integrations are built.

### Online payments (ADR-0036)

The online lifecycle is described in [`payment-lifecycle.md`](payment-lifecycle.md). Its slices S1 to S7 are built. It covers:

- the obligation, attempts, refunds and refund proposals;
- the Stripe Checkout test-mode adapter;
- the verified webhook inbox;
- reconciliation;
- online amendments;
- the online posting matrix.

Cash behaviour is unchanged by it. The online posting matrix (its §8) is implemented and supersedes the §4.3 sketch below; it is still subject to accounting review.

**Gate.** The `payment.methods` policy accepts `card: true` only where `NODE_ENV` is `test` or `staging` (D-174): there is no real money there, because the Stripe adapter takes `sk_test_` keys only. Production stays refused ([payment-lifecycle](payment-lifecycle.md) §12a, point 4): a failed delivery still has no automatic refund of a prepayment. On staging, staff propose that refund by hand. Setup: [Stripe in test mode](runbooks/stripe-test-mode.md).

## 2. Financial sequencing

| Phase | Financial foundation | Tasks |
|---|---|---|
| 4 Orders | Money rules (D-003a), market on every financial row, immutable price snapshot, **cash payment obligation** (`EXPECTED`) with every cash order, settlement-input snapshot (commission rule and amount, discount funding, fee owner) | T-PRICING-001, T-PAY-CASH-001, T-ORDER-002 |
| 6 Delivery | Cash collection (expected vs collected, outcome, discrepancies), custody postings per delivery mode (platform courier done in session 24; merchant courier: T-DELIVERY-011), courier cash-in-hand and exposure, courier payout snapshot (session 24, ADR-0016) and accrual (session 24) | T-PAY-CASH-002, T-PAY-CASH-003 |
| 8 Finance | Remittance verification, settlements and four-eyes payouts, online sandbox, refunds, reconciliation, reports | T-SETTLEMENT-*, T-PAYMENT-* |

## 3. Ledger model

- `ledger_accounts (code, owner_type, owner_id, currency, market_id, normal_side)` — one account per (purpose, party, currency, **market**). Party accounts are created lazily.
- `ledger_transactions (kind, source_type, source_id, market_id, reverses_id)` — `UNIQUE (source_type, source_id, kind)` is the **permanent** duplicate-posting barrier; it lives as long as the ledger, unlike 72-hour idempotency records (D-023).
- `ledger_entries (transaction_id, account_id, direction, amount_minor > 0, currency, market_id)` — the entry's market and currency must equal its account's (composite FK) and its transaction's market (trigger). Σ debits = Σ credits per currency (deferred trigger). A transaction therefore never mixes markets.
- Immutable (runtime role: SELECT/INSERT only; triggers block UPDATE/DELETE/TRUNCATE). Corrections are reversals or adjusting transactions.

### Development chart of accounts (accounting review pending)

See the [accounting review package](accounting-review-package.md) and [ADR-0034](adr/0034-accounting-chart-and-reports.md) for the code catalogue, report design and open principal-or-agent decision.

`owner` P = platform, M = merchant, C = courier, U = customer, E = employee. All accounts exist per currency and market.

| Code | Owner | Normal | Meaning |
|---|---|---|---|
| `courier_cash_in_hand` | C | Dr | Customer cash held by a platform courier, owed to the platform |
| `platform_cash` | P | Dr | Cash the platform holds (remittances received) |
| `bank_clearing` | P | Dr | Bank or payout channel |
| `payment_provider_clearing` | P | Dr | Funds at the online provider |
| `customer_prepayments` | P | Cr | Online payments captured for orders not yet completed |
| `merchant_payable` | M | Cr | Owed by the platform to the merchant |
| `merchant_receivable` | M | Dr | Owed by the merchant to the platform (commission on merchant-collected cash, rounding gains it holds) |
| `courier_payable` | C | Cr | Courier earnings owed |
| `courier_receivable` | C | Dr | Amounts the courier owes after an approved finding |
| `refunds_payable` | U | Cr | Refund liability until the refund is actually paid |
| `revenue_commission` | P | Cr | Commission |
| `revenue_delivery_fee` | P | Cr | Delivery fees owned by the platform |
| `cash_rounding_result` | P | Cr | Cash rounding gains (credit) and losses (debit) |
| `expense_platform_discount` | P | Dr | Platform-funded discounts |
| `cash_in_transit` | P | Dr | Office cash on its way to the bank, not yet confirmed (D-173a) |
| `office_cash_suspense` | P | Dr | Office or deposit shortage waiting for review |
| `employee_receivable` | E | Dr | Owed by a staff member after a proven fault; recorded only |
| `office_overage_held` | P | Cr | Office surplus held for its owner; never income by itself |
| `courier_extra_cash_held` | C | Cr | Extra cash from a courier, held for its owner |
| `company_books_account` | P | Cr (equity) | Money moved to and from the company books |
| `expense_bank_charges` | P | Dr | Bank charges not linked to a payout |
| `expense_courier_cost` | P | Dr | Courier earnings |
| `expense_courier_compensation` / `expense_merchant_compensation` | P | Dr | Compensation under an approved policy |
| `expense_customer_refunds` | P | Dr | Refunds of an item claim the platform bears, and goodwill (T-PAYMENT-009) |
| `expense_cash_loss` | P | Dr | Approved write-offs |
| `cash_collection_suspense` | P | Dr | Customer paid less than due, pending review |
| `cash_remittance_suspense` | P | Dr | Courier remitted less than held, pending review |
| `cash_overpayment_suspense` | P | Cr | Customer paid more and kept no change, pending resolution |

## 4. Posting rules and worked examples

**Example order** (market `ADEN`, currency YER, exponent 2, cash rounding 100 minor units; illustrative fixture values, not approved prices):

| Symbol | Meaning | Minor units |
|---|---|---|
| L1 | 1 × item 124975 + option 15000 | 139975 |
| L2 | 1 × item 124975 | 124975 |
| S0 | Items subtotal | 264950 |
| Dm | Merchant-funded discount (L1 10566, L2 9434 by largest remainder) | 20000 |
| B | Commission base = S0 − Dm | 244950 |
| C | Commission 1500 bps × B = 36742.5 → half-up (L1 19412, L2 17331 by largest remainder) | 36743 |
| Dp | Platform-funded discount (L1 7925, L2 7075) | 15000 |
| F | Delivery fee | 80000 |
| E | Exact payable = B − Dp + F | 309950 |
| R | Cash payable = half-up to 100 → 3099.50 YER → 3100 YER | 310000 |
| ρ | Rounding R − E (platform gain) | +50 |
| P | Courier payout (snapshotted at acceptance) | 60000 |

Merchant entitlement from items = B − C = 208207.

### 4.1 Platform courier — cash (`PLATFORM_ONLY`, platform leg of `STORE_FIRST_THEN_PLATFORM`)

Chain: customer → platform courier → platform → merchant.

| Event | Debit | Credit | Check |
|---|---|---|---|
| Delivered, collected K = R = 310000 | `courier_cash_in_hand` 310000; `expense_platform_discount` 15000 | `merchant_payable` 208207; `revenue_commission` 36743; `revenue_delivery_fee` 80000; `cash_rounding_result` 50 | 325000 = 325000 |
| Courier payout accrued (at `DELIVERED`) | `expense_courier_cost` 60000 | `courier_payable` 60000 | ✓ |
| Courier remits 310000 | `platform_cash` 310000 | `courier_cash_in_hand` 310000 | ✓ |
| Merchant payout succeeds | `merchant_payable` 208207 | `bank_clearing` 208207 | ✓ |
| Courier payout succeeds | `courier_payable` 60000 | `bank_clearing` 60000 | ✓ |

A rounding **loss** (e.g. E = 309940 → R = 309900, ρ = −40) debits `cash_rounding_result` 40 instead.

### 4.2 Merchant courier — cash (`STORE_ONLY`, store leg)

**Built (T-DELIVERY-011, ADR-0041).** Chain: customer → merchant courier → merchant. The platform never touches the cash; F belongs to the merchant. The payment records `cash_custody = MERCHANT`; platform exposure, held cash, handovers, closes, reconciliation and cash refunds count PLATFORM custody only.

| Event | Debit | Credit | Check |
|---|---|---|---|
| Delivered, merchant collected 310000 | `merchant_receivable` 36793 (C + ρ); `expense_platform_discount` 15000 | `revenue_commission` 36743; `cash_rounding_result` 50; `merchant_payable` 15000 | 51793 = 51793 |
| Settlement offset | `merchant_payable` 15000 | `merchant_receivable` 15000 | ✓ |

Net: the merchant owes 21793. Cross-check: it holds 310000 and is entitled to B − C + F = 288207; 310000 − 288207 = 21793 ✓. A rounding loss reduces the receivable instead (the platform owes the merchant the difference).

### 4.3 Online payment (sandbox until D-018a), platform courier

| Event | Debit | Credit | Check |
|---|---|---|---|
| Captured (exact E, no cash rounding) | `payment_provider_clearing` 309950 | `customer_prepayments` 309950 | ✓ |
| Order completed | `customer_prepayments` 309950; `expense_platform_discount` 15000 | `merchant_payable` 208207; `revenue_commission` 36743; `revenue_delivery_fee` 80000 | 324950 = 324950 |
| Cancelled before completion, full refund **requested** | `customer_prepayments` 309950 | `refunds_payable` 309950 | liability only |
| Refund **SUCCEEDED** (provider confirmed) | `refunds_payable` 309950 | `payment_provider_clearing` 309950 | disbursement |
| Refund `FAILED` | – (liability stays; retry or alternative refund) | – | |

**Discounts (ADR-0048, built).** An order carries one discount, so the example above with both `Dm` and `Dp` illustrates the posting rules, not an order the system makes. Each half alone is tested from quote to ledger and statement (`promotions.int-spec.ts`): store offer `Dm` 20000 → `C` 36743, cash `R` 325000, merchant owed 208207; platform code `Dp` 15000 → `C` 39743, `R` 330000, merchant owed 225207. No posting rule or account changed. The refund view of a completed discounted order (`GET /admin/orders/:orderId/refunds`, `lineSuggestions`) proposes each line's allocation from its stored share; the approver still states it (D-032). A completed cash order has no line-refund route.

**Partial refund after completion** of line L2 (customer is owed L2 − its discounts = 124975 − 9434 − 7075 = 108466):

| Event | Debit | Credit | Check |
|---|---|---|---|
| Refund approved | `merchant_payable` 98210 (L2 base 115541 − L2 commission 17331); `revenue_commission` 17331 | `expense_platform_discount` 7075; `refunds_payable` 108466 | 115541 = 115541 |
| Refund succeeded | `refunds_payable` 108466 | `payment_provider_clearing` 108466 | ✓ |

### 4.4 Delivery fee ownership change on fallback

**Built (T-DELIVERY-011).** When a `STORE_FIRST_THEN_PLATFORM` order falls back to a platform courier, the confirmed customer total does not change. The posting at delivery uses the **actual** fulfilment mode (4.1: F becomes platform revenue; courier payout is a platform expense even if it exceeds F). The change is recorded in `delivery_fee_ownership_changes` (from, to, reason, actor, time) and appears on the merchant statement.

### 4.5 Cash discrepancies (held in suspense until reviewed)

| Case | Posting at the event | Resolution (after review, with reason) |
|---|---|---|
| **Customer collection shortage** (K = 300000 < R) | 4.1 line with `courier_cash_in_hand` 300000 + `cash_collection_suspense` 10000 | → `courier_receivable` (courier responsible), → `expense_cash_loss` (approved write-off), or customer pays later (`platform_cash` / suspense). The customer is never charged again automatically. |
| **Courier remittance shortage** (holds 310000, remits 305000) | `platform_cash` 305000; `cash_remittance_suspense` 5000 / `courier_cash_in_hand` 310000 | Same options; never automatic courier debt |
| **Overpayment kept** (K = 320000, no change) | 4.1 line with `courier_cash_in_hand` 320000; extra Cr `cash_overpayment_suspense` 10000 | Audited refund: `cash_overpayment_suspense` → `refunds_payable` → disbursement. No customer wallet. |
| **Change returned** | Recorded on the payment (`change_returned_minor`); collected = R | – |
| **Merchant collection discrepancy** (merchant courier; short, over or disputed) | No ledger change; `cash_discrepancies` row with `custody = MERCHANT` for review | `NO_LEDGER_EFFECT` only, four eyes; no platform refund of an overpayment |
| **Disputed collection / cash loss** | `cash_collection_suspense` | Review; approved write-off only |

Missing cash a courier brings before the review reduces the suspense, and the review covers only
the rest (D-173e). Cash that leaves or reaches the office outside a hand-in is in
[settlement-lifecycle §13](settlement-lifecycle.md#13-office-and-courier-cash-t-settlement-008).

### 4.6 Other cases

| Case | Rule |
|---|---|
| Failed delivery after pickup (cash) | Payment `NOT_COLLECTED`; no revenue. Courier/merchant compensation only under an approved reason-based policy (`expense_*_compensation` / payable). |
| Cancellation after preparation | No customer charge (no fees in the MVP). Merchant compensation only under an approved policy. |
| Failed or unknown payout | No posting until `SUCCEEDED`; `UNKNOWN` is reconciled; a retry is a new payout row with its own source id. |
| Correction of a posted transaction | Reversal (`reverses_id`) plus a corrected transaction, both four-eyes approved when manual (D-017b). |
| Restored backup (D-024) | Ledger source ids and provider references prevent re-posting; provider calls are reconciled before being retried. |

### 4.7 Implementation (session 24, T-PAY-CASH-003)

**Not reviewed by an accountant; not for real money (D-013).**

| Posting | Written by | When (same DB transaction) | Ledger kind / source |
|---|---|---|---|
| §4.1 or §4.2 cash delivered (by the actual leg), with §4.5 differences | ordering (`OrderFulfilmentAdapter.complete`) from the order snapshot and the payment | the courier's `delivered` | `cash.delivery_collected` / `payment` |
| Courier pay earned | delivery (`delivered`), from the assignment's pay snapshot | same | `courier.payout_accrued` / `delivery_assignment` |
| Courier cash handed in | payments (`recordHandover`) | Finance records the handover | `cash.handover_received` / `courier_cash_handover` |

- **Building the lines:** `payments/domain/cash-postings.ts` builds them; `CashPostingsService` creates accounts lazily per (code, owner, currency, market) and posts through `LedgerService`. The ledger's `(source_type, source_id, kind)` key makes every posting happen once.
- **Lines:**
  - zero amounts are left out;
  - the courier's cash-in-hand line is what they kept (K), never the amount due (R);
  - a disputed collection uses the same amounts, and the dispute is in the payment and the posting metadata.
- **Fails closed** (`CASH_POSTING_UNSUPPORTED`) for non-zero service fees or taxes (no approved accounts), and a snapshot whose totals do not add up.
- **Online payments** are posted by the payments module's `OnlinePostingsService` through the same registry ([payment-lifecycle §8](payment-lifecycle.md#8-ledger-posting-matrix-online-flows)); they exist only where card payments can be switched on (the test environment).
- **Older data:** deliveries completed before session 24 have no postings. For couriers with such deliveries, the books' cash-in-hand is lower than the cash computed from payments and handovers. The exposure check therefore still uses payments − handovers.

### 4.8 Courier cash reconciliation (session 24, T-SETTLEMENT-003, ADR-0017)

**Development rules; not reviewed by an accountant.**

| Event | Debit | Credit | Ledger kind / source |
|---|---|---|---|
| Close with less than held (shortage S) | `cash_remittance_suspense` S | `courier_cash_in_hand` S | `cash.remittance_shortage` / `cash_discrepancy` |
| Approved: courier responsible | `courier_receivable` S | the suspense the shortage is in (`cash_remittance_suspense` or `cash_collection_suspense`) | `cash.discrepancy_resolved` / `cash_discrepancy` |
| Approved: write-off | `expense_cash_loss` S | same suspense | same |

- **The counted part of a close** is an ordinary handover (§4.1).
- **Four eyes:** the approver differs from the proposer by user id.
- **Settled elsewhere, not here:** overpayments, disputes without a shortage, and "customer pays later".
- **Exposure** includes unsettled remittance shortages.

Ledger reports (account, merchant and courier statements, custody, receivables, payables, suspense) are read-only views over these entries: see ADR-0034 and the Ledger reports section of api-contracts.md.

## 5. Settlements

> **Built** (module `settlement`): runs and schedules, statements, approval, manual payouts and collections, the payout provider port with a fake adapter, reconciliation, returns, reports and screens (admin finance pages, merchant statements, courier earnings statements). **Not built:** a real payout provider (D-018a) and notifications for payout events. Payouts stay disabled in production. See [`settlement-lifecycle.md`](settlement-lifecycle.md) §4–§10 and [ADR-0038](adr/0038-posting-rules-settlements-and-payouts.md). This section summarises how the approved decisions are reflected.

- **Streams.** There are three streams, each settled on its own:
  - **merchant settlement:** `merchant_payable` and `merchant_receivable`;
  - **courier earnings:** `courier_payable`;
  - **courier cash remittance:** `courier_cash_in_hand`, through the §4.8 close.

  Cash in hand is never netted against earnings. A reviewed courier debt is deducted from earnings only per case (D-038, approved; policy `settlement.courier_receivable_offset`, off by default).
- **Schedules (D-011 pilot defaults: weekly merchant, weekly courier, daily remittance)** are market policies with a required time zone (`settlement.merchant_schedule`, `settlement.courier_schedule`), effective-dated. D-037 records the approved Aden values, but nothing seeds them; without a schedule, a market has manual statements only.
- **Eligible balances come from the ledger.** A statement claims each ledger entry of the party's stream accounts **once**, enforced by a primary key on the entry. An exclusion constraint keeps statement periods from overlapping. A late-committed entry goes to the next statement. Statement lines are an immutable snapshot, and the approval is bound to their hash. The invariant is: ledger balance = Σ outstanding of open statements + Σ period nets of drafts + Σ unclaimed entries. `SettlementInvariantService` checks it and tests call it; the nightly job that would run it is not built.
- **Offset (D-012 "receivables and payables offset through approved settlement rules").** At statement approval, the merchant's position is moved into one account (`settlement.normalised`); the merchant then either is owed money or owes it. A merchant who owes the platform is carried forward or collected (D-042).
- **Four eyes (D-017b), step-up on every step:**
  - statement submit / approve;
  - payout prepare / approve;
  - manual payout execute / confirm (D-039);
  - payout destination propose / verify;
  - collection record / confirm;
  - adjustment propose / approve.

  Each pair is checked by user id in the service and by CHECK constraints. Approval is bound to a hash of the amount, the allocations and the destination version; any material change cancels it.
- **Partial payouts.** A payout allocates amounts over approved statements. Database counters (`reserved + paid ≤ payable`) prevent over-allocation, even with concurrent requests. An unpaid remainder is carried into the next statement (states `PARTIALLY_PAID` and `CARRIED_FORWARD`, D-036).
- **No completed payout before confirmation.** A provider status, a verified webhook, or a second person with evidence confirms a payout. Only then are `payout.settled` lines posted. UNKNOWN keeps its reservation and is reconciled. "Not found" needs age, repeated checks and four eyes. A retry is a new payout, allowed only after the first is proven failed.
- **Real money stays disabled.** `SETTLEMENT_PAYOUTS_PRODUCTION_ENABLED=false` (default) keeps production payouts at `APPROVED`. The designed refusal of unreviewed (`DEVELOPMENT`) posting rules is not switched on: no production posting gate is bound, and market readiness has no rule-review check.
- **Posting rules (T-SETTLEMENT-002).** Every posting goes through a code registry of versioned rules ([`settlement-lifecycle.md` §2](settlement-lifecycle.md#2-posting-rule-registry)); administrators cannot author them. The non-online matrix is in its §3. The online P1–P12 rules are in the same registry; P3m and P12 are registered but not wired.

# Payment provider registry (T-PAYMENT-006, D-018a)

The payments module owns `payment_provider_configs` and `payment_provider_routes`. `CARD` is a method routed to an ordered set of adapter-backed configurations; it is distinct from the broad `ONLINE` value on historical payment records. Routes may have country, market and currency scope. The most specific matching scope wins; only enabled providers with a registered adapter and the requested capability are returned. Production excludes development-only adapters. Selection applies to new attempts only: after UNKNOWN, keep the original provider and idempotency key until status or reconciliation resolves it.

Credentials are encrypted at rest with `COMMUNICATION_CREDENTIALS_KEY`, never read from the admin API. The admin registry exposes a configured flag, health and last connection test, webhook and reconciliation status. Production electronic payments remain disabled pending D-018a eligibility and settlement approval. See [ADR-0033](adr/0033-payment-provider-registry.md).

