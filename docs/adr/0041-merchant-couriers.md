# ADR-0041: Merchant couriers, delivery legs and cash custody

- **Status:** Accepted (T-DELIVERY-011, slice A: backend)
- **Decision sources:** D-014 (delivery modes and fallback), D-022 (merchant courier nomination and Operations approval), D-012 (cash custody), D-011 (courier pay), D-008 (dispatch), D-013 (posting rules need an accountant's review), D-056 (online orders with merchant couriers, open).

## Context

Branches could be set to `STORE_ONLY` or `STORE_FIRST_THEN_PLATFORM`, but nobody could deliver for them, so their quotes were refused. The posting rule for cash kept by a merchant's courier (N6) existed without a caller.

## Decision

1. **One courier profile, two kinds.** A merchant courier is a `courier_profiles` row with `kind = MERCHANT`, an employer and a branch scope. The same approval, availability, location and assignment code serves both kinds. Employment ends once; the person may then accept another nomination or apply as a platform courier.
2. **Nomination by phone, without disclosure.** The merchant gets the same answer whether or not an account uses the number, and sees the name and number only after the person accepts from the account whose verified phone it is.
3. **The leg is a fact of the delivery**, not a reading of the store's setting at the time of use: `deliveries.leg`, copied to offers and assignments. It only moves STORE → PLATFORM, only for STORE_FIRST, only while searching without a courier, and the database enforces that and the courier's kind.
4. **The books and the custody follow the leg that delivered.** The store leg posts N6 and records `payments.cash_custody = MERCHANT`; the platform leg posts N1. Both rules share one ledger key, so a payment posts once. Every query over collected courier cash counts `PLATFORM` custody only.
5. **Merchant cash differences** (short, over, disputed) are reviewed with four eyes and closed with `NO_LEDGER_EFFECT`. The platform never refunds an overpayment it never held.
6. **Fee ownership on fallback** is an append-only record, shown on the merchant statement. It is not a posting: N1 already books the fee as platform revenue.
7. **No circular import:** the `merchants` module declares a `StoreCourierRegistry` port; delivery registers the answer to "which branches have an approved courier?" for browse and quoting.

## Consequences

- `dispatch.store_leg` `{maxOffers: 5, maxMinutes: 5}` and `merchant.courier_nomination` `{validityDays: 7}` are engineering defaults, configurable per scope, not approved commercial values.
- The store leg's time limit is measured from the start of the leg, not restarted by a release.
- A `STORE_ONLY` delivery whose couriers all disappear after ordering stays searching and escalates; Operations or the merchant has to act. There is no override to the platform for it.
- A branch that serves a few couriers can be listed while all of them are offline: availability is not part of the listing condition.
- Online orders of these branches are refused until D-056 is decided.
- Not in slice A: the screens (slice B, below) and manual assignment by the merchant.
- Screens (slice B): a nominee answers in the **customer app**. `COURIER_APP` sign-in requires the COURIER role, which only Operations approval grants, so a first-time nominee cannot sign in there. Letting a person without the role in would change the approved authentication rules (an owner decision); the API already lets any signed-in account with the nominated, verified phone answer. The courier app only lets an existing courier decline.
