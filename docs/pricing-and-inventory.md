# Pricing, quotes, money, and inventory

> **Status: APPROVED (D-003a, D-004, D-010, D-011 model, D-015, D-016, D-020; session 10).** Commercial values (commission rates, fees, minimum orders, payout rates, limits) are **not** approved: they are versioned configuration. Development fixtures are marked `fixture: true` and are refused when `NODE_ENV=production`, so production never silently uses invented prices. Sources: plan §8.4, §8.5, §9.3, §14; TR-A12, TR-A13, TR-A14, TR-A18, TR-A22.

## Money rules (D-003a, approved)

| Rule | Approved behaviour |
|---|---|
| Representation | PostgreSQL `BIGINT` minor units; TypeScript `bigint`; API amounts are decimal strings of minor units: `{ "amountMinor": "1280000", "currency": "YER" }` |
| Currency metadata | `currencies(code, exponent)`; YER exponent 2. Cash rounding is a **market** setting (`markets.cash_rounding_minor`, initially 100 for YER markets). |
| Markets | Every financial row carries `market_id`. Two markets may both use YER and are still never combined (D-004). |
| Range | Every single amount is `0 ≤ amount ≤ 10^15` minor units (`MAX_AMOUNT_MINOR`); lower business limits are configuration. Quantities are integers `1 ≤ qty ≤ 1000` per line. Multiplication and sums are checked against the range before persistence (`MONEY_OUT_OF_RANGE`). |
| Signs | Persisted unsigned amounts are ≥ 0. Negative effects use an explicit direction, a reversal or the opposite ledger side. Signed intermediates and balances are allowed in calculations. |
| Rates | Integer basis points (1500 = 15%). `percentage(base, bps) = round_half_up(base × bps / 10000)`. |
| Commission | Computed **once** on the order-level commission base, rounded half-up to the minor unit. Per-line amounts (for refunds) come from allocation, not from per-line rounding. |
| Allocation | Largest-remainder method: floor each share, then give the leftover units one by one to the largest fractional remainders; ties go to the **earlier line** (input order). Shares always sum exactly to the total. |
| Cash rounding | Cash orders only: the final payable total is rounded **half-up once** to the market's increment. The difference is a separate visible line on quote, order and receipt, and posts to `cash_rounding_result`. Online orders are charged the exact amount. |
| Currencies | Adding, comparing or allocating amounts with different currencies or markets throws. One currency and one market per order. |
| Floating point | Never used for money. |

### Worked examples

| Case | Input | Result |
|---|---|---|
| Half-up percentage | 244950 × 1500 bps = 36742.5 | 36743 |
| Below half | 244949 × 1500 bps = 36742.35 | 36742 |
| Cash rounding exactly half | 309950 → increment 100 | 310000 (+50) |
| Cash rounding below half | 309940 | 309900 (−40, platform loss) |
| Cash rounding already whole | 310000 | 310000 (0; no rounding line shown) |
| Allocate 20000 over [139975, 124975] | 10566.14 / 9433.85 → floors 10566 + 9433 = 19999 | [10566, 9434] (leftover to larger remainder .85) |
| Allocate 15000 over [139975, 124975] | 7924.60 / 7075.39 → floors 14999 | [7925, 7075] |
| Allocate 1 over [1, 1, 1] | all remainders equal | [1, 0, 0] (tie → earliest line) |
| Allocate 10 over [1, 1, 1] | 3.33 each | [4, 3, 3] |
| Different currencies | YER + USD | `CURRENCY_MISMATCH` |
| Over range | 10^15 + 1 | `MONEY_OUT_OF_RANGE` |

Refund and posting examples that use these numbers are in [`payments-and-settlements.md`](payments-and-settlements.md#4-posting-rules-and-worked-examples).

### Invariants (tested)

1. Σ allocated shares = total, for every allocation.
2. `exact payable = items − merchant discounts − platform discounts + delivery fee + service fee + tax`, and `cash payable = exact payable + rounding`.
3. Commission ≤ merchant entitlement from items (B); discounts never push any total below zero.
4. Every ledger transaction balances per currency, within one market.

## Price components and the quote (D-011, D-016)

The server computes every component (plan §14.1). The client never sends totals.

```text
itemsSubtotal      = Σ line (unitPrice + Σ optionPrices) × qty
merchantDiscounts  = Σ discounts with fundedBy = MERCHANT         (reduce merchant earnings)
platformDiscounts  = Σ discounts with fundedBy = PLATFORM         (platform expense; merchant entitlement unchanged)
commissionBase     = itemsSubtotal − merchantDiscounts             (excludes delivery, service fees, tax)
commission         = strategy(commissionBase)                      PERCENTAGE (bps) | FIXED, capped at commissionBase
deliveryFee        = the fixed amount of the most specific delivery-fee rule (no distance strategy: no verified routing, D-020)
serviceFee         = 0 (disabled initially)
tax                = 0 unless a confirmed requirement is configured (no invented rates)
exactPayable       = itemsSubtotal − merchantDiscounts − platformDiscounts + deliveryFee + serviceFee + tax
cashRounding       = cash orders only, half-up to market increment
payable            = exactPayable + cashRounding
minimum order      = per store, on itemsSubtotal; MINIMUM_ORDER_NOT_MET below it
```

- **Fee ownership:** the delivery fee belongs to whoever delivers: the platform for platform couriers, the merchant for merchant couriers. The order stores the fee amount and the delivery stores the actual mode; a fallback from the store to a platform courier is recorded in `delivery_fee_ownership_changes` (payments doc §4.4).
- **Courier earnings** are independent of the fee: `base + optional distance component`, versioned per market, **snapshotted when the courier accepts** the assignment. The distance component uses the straight-line distance from the branch to the drop-off.
- **Versioned rules and precedence:** pricing rows (`pricing_rules`, `commission_rules`, `courier_pay_rules`) carry a version, scope and validity window. Precedence is most specific first: **branch > merchant > service area > city > market**; delivery fees also have a **zone pair** level (the branch's zone to the customer's zone) between merchant and service area (owner, session 41). The **minimum order** is the higher of the platform policy `order.minimum` (market, city or zone) and the branch's own minimum. Distance strategies wait for verified road routing; commission rules also have a **business category** level (restaurant, grocery) between city and market (owner, session 39). Within a scope, the newest active version; a running **commission promotion** (a rule with an end date) comes before the standard rate of its own level only, so a merchant or branch with its own rate keeps it. Exactly one rule must apply, otherwise `PRICING_NOT_CONFIGURED` (never a hidden default).
- **Fee on store cards (T-PRICING-006):** a store list for a delivery point shows the delivery fee of each branch, chosen by the same rule selection as the quote, in a fixed number of queries per page. It is information only: the quote decides what is charged. No matching rule shows nothing.
- **Quote record:** `price_quotes` stores the cart hash, every component, the rule versions used, market and `expires_at` (default **5 min**, configurable).
- **Order creation** re-prices inside the creation transaction and compares with the quote. Any difference, or an expired quote, gives `409 QUOTE_CHANGED` with a fresh quote.
- **Settlement-input snapshot** stored on the order: commission strategy, rule id and version, bps or fixed amount, computed commission; each discount with `funded_by`; delivery fee and owner; rounding; market.

### Discounts (ADR-0048)

- **Which one.** Offers apply by themselves: the largest wins (tie: lowest id). A code replaces the offer only when worth more; otherwise the quote keeps the offer with `promoNotice: PROMO_STORE_OFFER_BETTER`.
- **Amount.** A percentage (basis points, optional ceiling) or a fixed amount of the eligible lines (the whole store, or chosen products for a store offer), rounded half-up once on their sum and capped at it. Fees are never discounted. The minimum order looks at items before discounts. A discount never makes the payable amount zero: the order gets none (`PROMO_DISCOUNT_EXCEEDS_TOTAL`).
- **Budget and use.** Quoting reserves nothing. Order creation locks the promotion row (after stock), re-checks state, period, per-customer limit and `reserved + spent + amount ≤ budget`, and writes one redemption. Completion spends it; every other ending releases it; a refund gives back neither. A code is never cut to fit what is left of a budget: it is refused.
- **Item removal before acceptance.** A line keeps `ceil(share × kept ÷ ordered)`; conditions are not checked again, the total never rises, commission is recomputed and the reservation falls with the discount.

## Financial model (D-011, D-012, D-013; T-REQ-005)

The model and its configuration structure are approved (D-011, D-012, D-013 and the session 28/39/41/42 decisions). **No commercial value is approved**, and **no posting rule has accounting approval**. The settlement side (postings, statements and manual payouts; disabled for real money) is described in [`settlement-lifecycle.md`](settlement-lifecycle.md) ([ADR-0038](adr/0038-posting-rules-settlements-and-payouts.md)). Its §11 maps every element to where it is configured and where it is snapshotted.

| Element | Approved model | Configured in | Snapshotted at |
|---|---|---|---|
| **Commission** | Percentage primary, fixed allowed. Base = products and options after merchant-funded discounts; delivery, service fees and taxes excluded. Never above the merchant entitlement. Reversed proportionally on approved refunds | `commission_rules`. **Precedence:** branch > merchant > delivery area > city > business category > market. A promotional rule replaces the standard rate of its own level only. Effective dates | Order creation (rule id, version, strategy, rate or fixed amount, computed value); order revisions |
| **Delivery fee** | Paid by the customer unless an approved promotion covers it. Platform-courier fees are platform revenue; merchant-courier fees belong to the merchant. A `STORE_FIRST_THEN_PLATFORM` fallback never raises the confirmed total | `pricing_rules`. **Precedence:** branch > merchant > zone pair > service area > city > market. Zone-based first; distance only with verified routing | Order creation; the actual fee owner at dispatch (delivery mode plus an audited ownership change) |
| **Discounts and promotions** | One discount per order, funded by the store (an offer) or the platform (a promo code). A store offer reduces merchant earnings and the commission base; a platform code is a platform expense and does not ([ADR-0048](adr/0048-offers-and-promo-codes.md), see below) | `promotions` (offers by owners and managers; codes by Operations, approved by Finance) within the market policy `promotions.limits` (no default: nothing runs without it) | Quote → order creation: promotion id and each line's share (largest remainder); revisions and amendments |
| **Courier earnings** | Independent of the delivery fee. Base + distance + approved additions. Shown before acceptance; never reduced retroactively. Merchant couriers are paid by their merchant | `courier_pay_rules` (zone > city > market); `courier_addition_rules`; manual bonuses and adjustments (four eyes) | Acceptance (pay); calculation or approval (additions) |
| **Compensation** | Reason-, stage- and responsibility-based; never automatic; four eyes; immutable ledger adjustments | Manual proposals (built). Calculated strategies wait for approved rates | Approval |
| **Settlement and payouts** | Pilot schedules: merchant weekly, courier earnings weekly, cash remittance daily. Payables and receivables offset by approved rules. Four-eyes payouts | Market policies `settlement.*` (effective-dated; D-037 approved the Aden pilot values, nothing seeds them); payout methods and fee bearer (D-041) | Settlement run (policy revision); payout preparation (destination version, fee bearer) |
| **Posting rules** | Balanced, immutable, idempotent, per market and currency (D-013) | Code registry, versioned. Never administrator-authored | Event (rule version on the ledger transaction) |

**Effective dates.** Effective dates (rule `validFrom`/`validUntil`, policy `effectiveFrom`, T-CONFIG-004) change only operations that start after them (DC-004).

**Fixtures.** Development fixtures are rows with `fixture = true` and illustrative amounts. They are ignored by pricing outside development and refused by production readiness. Restaurants 10% and groceries 5% are **evaluation examples only** (session 28).

**ERP integration** is prepared, not chosen: stable account codes, source references, rule versions and an incremental export design are in `settlement-lifecycle.md` §11.

## Inventory (D-010, approved)

### Modes

| Mode | Default for | Behaviour |
|---|---|---|
| `AVAILABILITY_ONLY` | Restaurants | Per product/variant `is_available` flag. **No quantities are invented.** |
| `TRACKED` | Grocery stores with reliable counts | `on_hand`, `reserved`, `available = on_hand − reserved`, per sellable product or variant |

The mode is a store (branch) setting. Ingredient-level recipe inventory and warehouse management are out of scope.

### Tracked-stock operations

```sql
-- reserve, per line in deterministic order (by inventory_item id) to avoid deadlocks
UPDATE inventory_items SET reserved = reserved + :qty, version = version + 1
 WHERE id = :id AND on_hand - reserved >= :qty;            -- 0 rows → INSUFFICIENT_STOCK (whole tx rolls back)
INSERT INTO inventory_reservations (order_id, inventory_item_id, quantity, status, expires_at) …;
INSERT INTO inventory_movements (type 'RESERVE', …);

-- release (usable goods):   reserved -= qty                         movement RELEASE
-- partial release (D-015):  reserved -= removed qty                 movement RELEASE_PARTIAL
-- commit at PICKED_UP:      on_hand -= qty, reserved -= qty          movement SALE
-- write-off (reason):       reserved -= qty, on_hand -= qty          movement WRITE_OFF
-- manual adjustment:        on_hand = :new WHERE :new >= reserved    movement ADJUSTMENT (reason, permission)
```

- `CHECK (on_hand >= 0 AND reserved >= 0 AND reserved <= on_hand)`; every change writes an `inventory_movements` row with type, delta, reason, actor and order. Numbers never change without an explanation.
- **Reservation deadlines follow the order** ([`order-lifecycle.md`](order-lifecycle.md#4-inventory-reservation-owner-inventory-tracked-stores-only-d-010)): only reservations of `AWAITING_PAYMENT` orders expire.
- Goods prepared, consumed, spoiled or returned are never put back automatically: release or write-off is an explicit choice with a reason.

### Scenarios

| Scenario | Handling |
|---|---|
| Two customers buy the last unit | Conditional update: exactly one succeeds, the other gets `INSUFFICIENT_STOCK` (concurrency test) |
| Payment window passes on an unpaid online order | Sweeper: reservation `EXPIRED`, order `CANCELLED (PAYMENT_EXPIRED)` |
| Payment succeeded or store accepted | Reservation deadline cleared; it can no longer expire |
| Cancelled after preparation | Explicit release (usable) or write-off (reason) |
| Merchant lowers stock below reserved | Rejected; the UI shows the reserved quantity |
| Grocery partial availability | D-015 below |

## Grocery partial fulfilment (D-015, approved)

- Fixed-unit and fixed-pack products only. No variable weight, no free-form substitutions.
- The customer picks a preference at checkout: `REMOVE_AND_CONTINUE`, `ASK_ME`, `CANCEL_ORDER`.
- The merchant marks unavailable products and quantities. The backend recomputes items, discounts (each line keeps its share, ADR-0048), commission, minimum-order eligibility, rounding and payable. **The confirmed total never increases** without explicit approval.
- `REMOVE_AND_CONTINUE`: one transaction writes an `order_revisions` row, releases the removed reservation quantity, updates the cash obligation (re-rounded) or requests the online partial refund.
- `ASK_ME`: an `order_amendments` row `PENDING` with `respond_by` (configurable). Approve → as above; decline or timeout → cancel per D-007 (or continue only if the preference says so).
- No fulfillable items left, or the minimum order is no longer met → never proceed silently: cancel (or ask, under `ASK_ME`).
- Refund adjustments go through the refund workflow with the order revision as source id, so the same revision can never refund twice.
