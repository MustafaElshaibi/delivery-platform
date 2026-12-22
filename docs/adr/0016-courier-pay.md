# ADR-0016: Courier pay rules and the pay snapshot

- **Status:** Accepted (session 24, T-DELIVERY-010)
- **Decision source:** D-011 (approved). Courier pay is independent of the customer delivery fee. The initial strategy is fixed pay by delivery zone. The courier sees the pay before accepting, and the accepted pay and its rule version are snapshotted and never reduced afterwards. Amounts are entered by Finance in the dashboard; none is approved or hardcoded.

## Context

Couriers could take deliveries but no pay was attached to them: `delivery_assignments.payout_minor` existed and was always null. D-011 lists several strategies: fixed per delivery, fixed by zone, base plus distance, waiting time, failed-delivery compensation, bonuses and audited adjustments. It also allows market, zone and justified courier-specific rules.

## Decision

1. **Rules.** Pay is a versioned rule table, `courier_payout_rules`, built like `pricing_rules`:
   - Values never change (the same immutability trigger). A change is a new version, allocated under an advisory lock. Retiring sets `valid_until` once. Deleting and truncating are refused.
   - **Scopes, most specific first:** delivery zone (`SERVICE_AREA`), then `CITY` (the branch's city), then `MARKET`. "Fixed per delivery" is a market rule; "fixed by zone" is a zone rule.
   - **Strategies:**
     - `FIXED`: the base amount.
     - `BASE_PLUS_DISTANCE`: the base plus a per-km amount for the straight-line distance from the branch to the drop-off (D-020: no road distance yet). The distance part is rounded half up to a whole minor unit (D-003a), using integer arithmetic only.
   - Development fixtures are refused and ignored in production.
2. **Owner.** The table belongs to the **delivery** module, not to pricing.
   - Dispatch runs in the worker too. Importing `PricingModule` would pull its controller, the catalogue and inventory into the worker.
   - Pay is a courier matter, whereas pricing rules decide what the customer pays.
   - The resolver (`PayoutResolver`) is in `DeliveryCoreModule`. Administration (`PayoutRulesService`, `/admin/courier-payout-rules`) is in the API-only `DeliveryModule`.
3. **Where the zone comes from.** The delivery's zone is copied from the order when the delivery is created (`deliveries.service_area_id`), so delivery never reads the orders table. Deliveries created before this change have no zone; their pay falls back to the city, then the market.
4. **Snapshot on the offer, copied at acceptance.**
   - The pay is computed when an offer is made and stored on `delivery_offers` (amount, rule id, rule version).
   - The courier sees exactly that amount.
   - Acceptance copies it to `delivery_assignments`. It never looks the rule up again, so a rule change while the offer is open cannot alter it, and acceptance cannot fail for lack of a rule.
   - A trigger refuses any later change to the snapshot columns on both tables. Corrections will be separate, audited adjustments.
5. **No rule, no offer.**
   - If no rule applies, nobody is offered the delivery. It is escalated once with the reason `PAYOUT_NOT_CONFIGURED`, so Operations sees why.
   - The 30-second sweep offers it as soon as Finance adds a rule.
   - A manual assignment resolves the pay at that moment. It is refused with `422 PAYOUT_NOT_CONFIGURED` when no rule applies: no courier is ever assigned unpaid work.
6. **Market activation** also requires a current market-wide pay rule (readiness key `courierPayout`), registered by the delivery module with geo's `MarketReadiness`. For the same reason, ending the last current market-wide rule of an active market is refused (`409 PAYOUT_MARKET_RULE_REQUIRED`); a new version replaces it instead.
7. **Permissions.**
   - Reading rules needs `policies.read` (staff).
   - Adding or ending rules needs `policies.finance.manage` (Finance and SUPER_ADMIN), which already covers "cash limits, payouts, compensation". Every change is audited.
   - `GET /admin/courier-payout-rules/scopes` gives Finance the market's cities and zones by name without `geo.manage`.
8. **Earnings.** `GET /courier/earnings?since=` (at most 31 days back) lists deliveries the courier handed to the customer (assignment `COMPLETED` with end reason `DELIVERED`), with their pay and the total. Failed deliveries earn nothing until failed-delivery compensation exists.

## Consequences

- A market needs a pay rule before it can go live. Test and seed setups add a fixture market rule (600.00 YER; a development value).
- **Not done:**
  - waiting-time pay, failed-delivery compensation, bonuses, audited adjustments and justified courier-specific rules (later D-011 strategies);
  - the ledger accrual at `DELIVERED` (`expense_courier_cost` / `courier_payable`), which belongs to T-PAY-CASH-003;
  - paying the money out, which is settlement (Phase 8).
- Changing the rounding of the distance part, or measuring by road distance later, only affects offers made after the change, because the amount is stored on each offer.

## Addition rates, courier rates and reversals (T-DELIVERY-012)

- The addition rates that apply (waiting, failed delivery, return trip) are resolved when the offer is made, stored as rule ids on the offer, shown to the courier and copied to the assignment; rule values never change, so the id is the rate. Manual assignment and custody transfer take the rates in force then. Calculation reads only the snapshot: a later, retired or new rate changes nothing for that assignment.
- Offers and assignments from before the migration have no snapshot (`addition_terms_at` NULL) and keep the earlier behaviour: the zone, city or market rate in force when the pay is earned. Courier rates are never applied to them.
- A rate for one courier beats zone, city and market; it needs a reason and a second person.
- An approved addition may be reversed whole by two people, only while it is not in the ledger. No ledger reversal is made (not authorised); partial reductions remain open.
- The courier concerned can neither propose nor decide their own rate, addition or reversal. An older version of a courier rate cannot be approved over a newer approved one that has not ended.
