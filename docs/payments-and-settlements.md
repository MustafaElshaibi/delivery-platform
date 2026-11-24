# Payments, cash custody, ledger, and settlements

> **Approved:**
> - D-003 (BIGINT minor units, currency metadata, string API amounts)
> - D-013 (minimal double-entry ledger: immutable, balanced, idempotent, reversal-based)
> - D-018 (cash-first, provider interfaces, sandbox adapters only)
>
> **Proposed, awaiting approval:** every **posting policy** below (D-011, D-012), plus the chart of accounts. Per D-013, these need commercial and accounting review before launch.
>
> Not implemented yet. Sources: plan §8.8, §8.9, §10.4, §10.5, §14.4 and §15.

## 1. Payment methods

| Method | MVP | Notes |
|---|---|---|
| Cash on delivery | ✅ launch | Who collects depends on the delivery mode (D-014) |
| Online (wallet or gateway) | Architecture only | `PaymentProvider` port and a `SandboxPaymentProvider` that config refuses in production. No real provider until D-018a. |

The provider port, webhook verification, de-duplication, forward-only state, reconciliation of unknown outcomes and refunds are unchanged from the design in session 1. They are summarised in [`order-lifecycle.md`](order-lifecycle.md#3-payment-owner-payments).

## 2. Financial sequencing (session 2 correction)

| Phase | Financial foundation required | Tasks |
|---|---|---|
| 4 Orders | Money type and rules (D-003a). Immutable price snapshot. A **cash payment obligation** (`payments` row `EXPECTED`) created with every cash order. Settlement-input snapshot: commission rule and fee owner, recorded as data with no values hard-coded. | T-PRICING-001, T-PAY-CASH-001, T-ORDER-002 |
| 6 Delivery | **Minimal ledger** (accounts, balanced immutable transactions, idempotent posting by source event). **Cash collection** at delivery with expected and collected amounts. **Custody posting** per delivery mode. Courier cash-in-hand balance (the limit value is configurable). | T-LEDGER-001, T-PAY-CASH-002, T-PAY-CASH-003 |
| 8 Finance | Remittance verification, settlements, refunds, online provider sandbox, reconciliation, reports | T-SETTLEMENT-*, T-PAYMENT-* |

## 3. Ledger model (structure implemented in T-LEDGER-001, see ADR-0009; accounts still proposed)

- `ledger_accounts (id, code, owner_type, owner_id, currency, normal_side)`
  - One account per (purpose, party, currency).
  - Party accounts are created lazily: merchant, courier and customer.
- `ledger_transactions (id, kind, source_type, source_id, occurred_at, reverses_id)`
  - `UNIQUE (source_type, source_id, kind)` makes posting idempotent.
- `ledger_entries (transaction_id, account_id, direction, amount_minor > 0, currency)`
  - A deferred trigger enforces Σ debits = Σ credits per transaction and currency.
- **Immutable.** The runtime role cannot UPDATE or DELETE ledger rows (same pattern as ADR-0007), and triggers block UPDATE, DELETE and TRUNCATE for every role (only owner DDL, i.e. a migration, could disable them). A correction is a new transaction whose `reverses_id` points at the original.
- **Implemented status:** the engine (`LedgerService`) and its database guarantees exist. No business event posts yet. The codes below are proposals (D-011, D-012). In the implementation the owner is a column, so `courier_cash_in_hand:{courier}` becomes code `courier_cash_in_hand` with owner `COURIER:<id>`.

### Proposed chart of accounts (per currency)

| Code | Meaning | Normal side |
|---|---|---|
| `courier_cash_in_hand:{courier}` | Customer cash physically held by a platform courier and owed to the platform | Debit (asset) |
| `platform_cash` | Cash received from couriers at the platform | Debit |
| `merchant_payable:{merchant}` | What the platform owes the merchant | Credit (liability) |
| `merchant_receivable:{merchant}` | What the merchant owes the platform, e.g. commission on cash it collected itself | Debit |
| `courier_payable:{courier}` | Courier earnings owed by the platform | Credit |
| `courier_receivable:{courier}` | Shortages the courier owes the platform | Debit |
| `revenue_commission` | Platform commission | Credit |
| `revenue_delivery_fee` | Delivery fees owned by the platform | Credit |
| `expense_courier_cost` | Payouts to platform couriers | Debit |
| `expense_platform_discount` | Discounts funded by the platform | Debit |
| `suspense_cash_overage` | Overpayments pending resolution | Credit |
| `refunds_payable` / `customer_payable:{customer}` | Refunds owed to customers | Credit |

## 4. Cash custody models (proposed, D-012)

Approved delivery modes (D-014) produce **two different custody chains**. They must not share postings.

**Notation:**

| Symbol | Meaning |
|---|---|
| S | Item subtotal after merchant-funded discounts |
| Dm | Merchant-funded discount |
| Dp | Platform-funded discount |
| F | Delivery fee |
| C | Commission (on the base defined by D-011) |
| P | Courier payout |
| G | Grand total owed by the customer: G = S + F − Dp |
| K | Cash actually collected |

All amounts are snapshotted on the order (S, Dp, F, C, fee owner) or on the delivery (P).

### 4.1 Platform courier (`PLATFORM_ONLY`, or the platform leg of `STORE_FIRST_THEN_PLATFORM`)

**Chain:** customer → courier (custody) → platform → merchant.

| Event | Debit | Credit |
|---|---|---|
| Delivered, cash collected K = G | `courier_cash_in_hand` G; `expense_platform_discount` Dp | `merchant_payable` S − C; `revenue_commission` C; `revenue_delivery_fee` F |
| Courier payout accrued | `expense_courier_cost` P | `courier_payable` P |
| Courier remits cash R | `platform_cash` R | `courier_cash_in_hand` R |
| Remittance shortage X (approved) | `courier_receivable` X | `courier_cash_in_hand` X |
| Settlement: merchant paid | `merchant_payable` | `platform_cash` / bank |
| Settlement: courier netted | `courier_payable` | `courier_receivable`, then cash |

Clarifications:

- The platform-funded discount shows as an expense, and the customer pays G = S + F − Dp.
- Line 1 balances: G + Dp = (S − C) + C + F.
- Merchant-funded discounts are already deducted from S, so the merchant bears them.

### 4.2 Merchant courier (`STORE_ONLY`, or the store leg of `STORE_FIRST_THEN_PLATFORM`)

**Chain:** customer → merchant or merchant courier (custody stays with the merchant) → the merchant owes the platform its commission.

| Event | Debit | Credit |
|---|---|---|
| Delivered, merchant collected K = G | `merchant_receivable` C; `expense_platform_discount` Dp | `revenue_commission` C; `merchant_payable` Dp |
| Settlement | `merchant_payable` (offset) | `merchant_receivable` (netted); the merchant pays the remainder |

Clarifications:

- The platform never touches the cash, so no courier custody accounts are used.
- The delivery fee F belongs to the merchant (D-011 recommendation), so the platform posts nothing for F.
- The platform owes the merchant back any platform-funded discount the customer did not pay.

### 4.3 Exceptions (proposed rules)

| Case | Rule |
|---|---|
| **Shortage** (K < G) | The courier records K with a reason. The difference G − K posts to `courier_receivable` (platform courier) or `merchant_receivable` (merchant courier) only after finance approval. Until then it sits in a suspense account. The customer is never charged twice. |
| **Overpayment** (K > G), e.g. no change available | Posts to `suspense_cash_overage`. It is resolved as a customer credit or a refund (no customer wallet in the MVP, so finance decides) or as courier change returned. Requires a reason. |
| **Whole-rial cash** (D-003a) | Cash collection uses **whole-rial** amounts. G is computed in minor units and rounded **up** or **half-up** to whole rials as the final line of the quote, so collection is exact and the rounding line is visible to the customer. This needs confirmation. |
| **Failed delivery after pickup, cash order** | Nothing collected (`NOT_COLLECTED`), so no revenue posting. Goods return per D-009. If the courier is still paid (D-009 recommendation): `expense_courier_cost` / `courier_payable` P. If the merchant prepared the food: a merchant compensation policy is needed (**D-009 open**). |
| **Cancellation after preparation** | No customer payment for cash. Merchant compensation (if any) is platform expense, per D-007. |
| **Refund (online)** | A reversal transaction for the refunded portion, plus `refunds_payable` until paid. Commission on the refunded part is reversed proportionally, using the largest-remainder allocation. |
| **Correction of a posted entry** | A reversing transaction followed by a correct one. Never an UPDATE. |
| **Negative adjustments** | Always expressed as a positive amount on the opposite side. Ledger amounts are > 0, enforced by a CHECK. |

## 5. Settlements

- A period (frequency per D-011, configurable) produces statements per merchant and per courier from ledger balances at the cutoff. Lifecycle: `DRAFT → APPROVED → PAID` (see [`order-lifecycle.md`](order-lifecycle.md#5-settlement-owner-ledger)).
- Statement totals must equal the ledger movements for the period. This is a reconciliation test.
- Courier cash remittance is reconciled daily during the pilot. A configurable cash-in-hand limit blocks new cash offers (the value is not hard-coded).
