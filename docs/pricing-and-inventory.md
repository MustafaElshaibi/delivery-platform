# Pricing, quotes, money, and inventory

> **Status:** [Pending D-003, D-010, D-011, D-015, D-016]. Not implemented. This covers the prompt's `pricing.md` and `inventory.md`. Sources: plan §8.4, §8.5, §9.3, §14; TR-A12, TR-A13, TR-A14, TR-A18, TR-A22.

## Money rules (proposed for confirmation)

This is rule set D-003a. The representation itself is approved under D-003. The rules below must be confirmed before T-PRICING-001.

| Rule | Proposal |
|---|---|
| Currency metadata | `currencies(code, exponent, cash_rounding_minor)`. Example: YER has exponent 2 and `cash_rounding_minor = 100`, meaning cash is collected in whole rials. Each city references one currency. No exchange rates are stored or applied. |
| Overflow | Every stored amount satisfies `CHECK (amount_minor BETWEEN 0 AND 10^15)`. `Money` operations use `bigint` and throw `MONEY_OUT_OF_RANGE` beyond ±10^15. API input is validated as a digit string within that range. |
| Negative values | Stored amounts are never negative. Direction comes from the column meaning (discount, refund) or the ledger side. Negative intermediate values are allowed in calculations only. |
| Percentages | Basis points as integers. `round_half_up(base × bps / 10000)` to the minor unit, computed once per order on the defined base, not per line. |
| Allocation | Proportional splits (refunds across lines, commission reversal) use the largest-remainder method. Ties are broken by line order, so parts always sum exactly to the total. |
| Cash rounding | Cash orders only. The grand total is rounded half-up to `cash_rounding_minor` and shown as an explicit "rounding" line. The platform bears or keeps the difference, posted to a rounding account. Online orders are charged the exact amount. |
| Mixing currencies | An operation on two different currencies throws. One currency per order, and no cross-city sums. |

## Money representation (approved, D-003)

- **Storage:** `BIGINT amount_minor` plus `currency CHAR(3)` on every monetary row. A `currencies` table holds `{ code, exponent, cash_rounding_minor }`, with YER at exponent 2 per ISO 4217.
- **Code:** a `Money` value object (T-PRICING-001) with `add`, `subtract`, `multiply(qty)`, `percentage(bps, rounding)` and `allocate(ratios)` using the largest-remainder method. It throws on currency mismatch and never uses floating-point maths. `bigint` is used internally.
- **Wire format:** `{ "amountMinor": "1280000", "currency": "YER" }`. The amount is a string.
- **Rounding:**
  - Percentages (commission, percentage discounts) round half-up to the minor unit.
  - Customer-facing totals round to the currency's display rounding, which is whole rials if approved. Any rounding difference is shown explicitly as a line.
- **Scope:** one currency per city, configured as data. One currency per order. Amounts from different cities are never summed (TR-B01).

## Price components and the quote

The server computes every price component (plan §14.1). The client never sends totals.

```text
itemsSubtotal   = Σ line (unitPrice + Σ optionPrices) × qty
discountTotal   = Σ discounts (each tagged fundedBy: PLATFORM | MERCHANT)      [D-011]
deliveryFee     = pricing rule (zone/distance band) for city + store + address [D-011, D-020]
serviceFee      = 0 unless approved                                             [D-011]
taxTotal        = 0 unless legally required                                     [D-011 Q7]
grandTotal      = itemsSubtotal − discountTotal + deliveryFee + serviceFee + taxTotal
minimum order   = per store; MINIMUM_ORDER_NOT_MET if itemsSubtotal below it
```

- **Quote record.** `price_quotes` stores the cart hash, every component, the rule versions used and `expires_at`, with a proposed TTL of 5 min.
- **Order creation** re-prices the cart inside the creation transaction and compares the result with the quote. On any difference, or if the quote has expired, it returns `409 QUOTE_CHANGED` with a fresh quote (D-016).
- **Settlement-input snapshot.** These values are stored on the order (TR-A14):
  - `commission_rule_id` and `commission_bps`
  - per-discount `funded_by`
  - `delivery_fee_owner`
  - the planned courier payout

The values in plan §14.2 (for example a delivery fee of 800) are illustrative only. No fee, commission or price is hard-coded. All of them are versioned configuration rows that admins change, and every change is audited.

## Inventory

### Modes (D-010)

| Mode | For | Behaviour |
|---|---|---|
| `AVAILABILITY_ONLY` | Most restaurants | Each product or variant has a boolean `is_available`. No quantities, so no fake stock numbers (plan §8.4). |
| `TRACKED` | Groceries with reliable counts | `on_hand`, `reserved`, with `available = on_hand − reserved` |

### Tracked-stock operations (T-INVENTORY-002)

```sql
-- reserve (atomic, no read-then-write race; plan §14.3)
UPDATE inventory_items SET reserved = reserved + :qty, version = version + 1
 WHERE id = :id AND on_hand - reserved >= :qty;           -- 0 rows → INSUFFICIENT_STOCK
INSERT INTO inventory_reservations (order_id, item_id, qty, status, expires_at) …;

-- release: reserved -= qty (reservation ACTIVE → RELEASED)
-- commit at PICKED_UP: on_hand -= qty, reserved -= qty, movement SALE
-- manual adjustment: on_hand = :new WHERE :new >= reserved, movement ADJUSTMENT with reason
```

Constraints:

- `CHECK (on_hand >= 0 AND reserved >= 0 AND reserved <= on_hand)`
- Every change writes `inventory_movements(type, qty_delta, reason, actor, order_id)`. Numbers never change without an explanation.
- Multi-line orders reserve items in a deterministic order (by `item_id`) to avoid deadlocks.

### Scenarios

| Scenario | Handling |
|---|---|
| Two customers buy the last unit | The conditional update lets exactly one succeed. The other gets `INSUFFICIENT_STOCK`. Covered by a concurrency test. |
| Stock reserved but payment fails or expires | Reservation `expires_at` equals the payment window. The sweeper releases it and marks the order `CANCELLED`. |
| Cancelled after preparation started | The merchant chooses return-to-stock or write-off, recorded as a movement |
| Reservation expiry | Delayed job plus database sweeper |
| Merchant edits stock during active orders | Setting `on_hand` below `reserved` is rejected, and the UI shows the reserved quantity |
| Variants, options, units | Stock is tracked per variant. Options are not stock-tracked in the MVP. Units are descriptive only, with no weighed items (D-015). |
