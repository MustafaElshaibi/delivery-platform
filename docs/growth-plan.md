# Growth plan: from two store kinds to a marketplace

Written 2026-12-23. The owner asked for a platform as broad as the large delivery apps, where they can add restaurants, shops, supermarkets, pharmacies, home food and any other kind of store themselves (D-068 to D-072 in [`open-decisions.md`](open-decisions.md)). This page says what that needs, in what order, and what still needs the owner. The approved plan file is not changed; this is an approved extension of its first-phase scope. Tasks are in [`TASKS.md`](../TASKS.md), Phase 11.

## The idea

One engine, many kinds of store. Ordering, delivery, cash, settlement and support stay the same for every kind. What differs between a restaurant and a pharmacy is a small set of rules, and those rules become settings the owner edits, not code.

| Kind | Stock | Special rules | When it can open |
|---|---|---|---|
| Restaurant | Available or not | None | Now |
| Grocery | Counted | Customer says what to do when something is missing | Now |
| Supermarket | Counted | Same as grocery | When switched on in a market |
| Shop (any goods) | Counted | None | When switched on in a market |
| Bakery and sweets | Available or not | None | When switched on in a market |
| Home food | Available or not, or a daily number of portions | The cook's home address is hidden from customers; identity and food-safety documents are checked first | When switched on in a market |
| Pharmacy | Counted | Licence checked first; medicines that need a prescription are not sold in the app | After legal approval is recorded (D-069) |
| A new kind | The owner chooses | The owner chooses | When switched on in a market |

## Order of work

**Wave 1: any kind of store.** The base for everything else.

1. Store types as data, managed in the admin console, switched on per market (T-MERCHANT-007).
2. Customer home by category: a picture grid of kinds, then the stores of one kind, filters for open now and rating (T-MOBILE-010).
3. Products that need a prescription are marked and cannot be ordered (T-CATALOG-005).

**Wave 2: find and return.** What makes customers come back.

4. Search across stores and products near the customer, in Arabic and English (T-CATALOG-006, built, in review).
5. Store logo and cover picture (T-MERCHANT-008, done), with removal of unsuitable pictures by staff (T-MERCHANT-010, done).
6. Favourite stores, and "order again" at today's prices (T-MOBILE-011).

**Wave 3: grow the number of stores.** Adding hundreds of stores by hand does not scale.

7. "Add your store": an owner applies, uploads documents, and staff approve or refuse (T-MERCHANT-009).
8. Catalogue import from a spreadsheet file, checked before it is saved (T-CATALOG-007).

**Wave 4: sell more.**

9. Banners on the customer home, set by staff per market and period (T-CONTENT-001).
10. Orders for a later time (T-ORDER-011), which home kitchens need most.
11. Offers and promo codes (T-PROMO-001). The platform pays for its own codes, the store for its own offers (D-071). An accountant confirms the bookkeeping before real use.
12. Medicines on prescription (T-ORDER-012). Waits for D-072.

## Not in this plan

- **A customer wallet.** Excluded by the owner's earlier decision. Refunds go back the way the customer paid.
- **Parcels and rides.** A different business with other rules and insurance.
- **Paid subscriptions and points.** Useful once there are regular customers, not before.
- **More servers or services.** One application and one database serve this size. The load test (T-OPS-007) decides when that changes, not a guess.

## Advice for the launch

- Open with restaurants and groceries in Aden, then add one kind at a time. A category with two stores looks empty, so the app shows only kinds that have a visible store at the customer's address.
- Home food can be a real difference in Aden: few competitors list it. It needs a clear check of the cook and the kitchen first.
- Start pharmacies with items sold without a prescription, once a lawyer has confirmed what is allowed.
