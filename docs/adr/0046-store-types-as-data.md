# ADR-0046: Store types are managed data

- **Status:** Accepted (D-068, D-069), T-MERCHANT-007
- **Date:** 2026-12-23

## Context

`StoreKind {RESTAURANT, GROCERY}` was a database enum used by merchants, pricing, ordering, the consoles and the customer app. The owner wants to add any kind of store without code (D-068).

## Decision

- Table `store_types` (owner: merchants) replaces the enum. The behaviour that hung on the enum is on the row: `default_inventory_mode`, `asks_missing_items` (D-015), `hides_address`, `regulated`, `required_documents`. Other modules ask `merchants.public.ts`; no code branches on a type code.
- `stores.kind` and `commission_rules.store_kind` are text with a foreign key to `store_types.code` (RESTRICT). A code never changes and a type is never deleted. API field names stay.
- A type is offered in a market only while `store_type_markets` has it enabled. The migration enables RESTAURANT and GROCERY in every market that existed. **A market created later offers nothing until an administrator enables types.** This is the one rule that needs no special code and never offers a kind of store nobody chose; market activation readiness is unchanged. The development seed enables both for `aden-yer`.
- Not offered means: no new branch, no opening, not listed, not quoted, not ordered. Placed orders finish. Nothing about a placed order is read from the type again: ordering stores the chosen missing-items policy, inventory mode and prices.
- Required documents gate opening a branch; for a regulated type also every quote and order. Because a review is final and a licence can lapse, staff may **withdraw an acceptance** (ACCEPTED → REJECTED, audited). When no other accepted document of that type is left, the same transaction pauses the merchant's open branches whose type requires it, regulated or not (version and audit row per branch; never SUSPENDED). Opening and withdrawing both lock the merchant row. The newest state of each document counts; any accepted one of a type is enough.
- Regulated types: enabling, ending `regulated` or dropping a required document needs `markets.activate`, step-up and a reason. PHARMACY is seeded inactive and enabled nowhere (D-069).
- `hides_address` is a display rule read at the time of the request: public store reads and the customer's tracking `store` point get no address text and a point rounded to 2 decimals. Distance, coverage, dispatch, the merchant and staff use the exact data.
- A hidden address also hides the courier: within 1,000 m straight line of the exact pickup point the customer gets no position, read or live (`NOT_STARTED`, which the released apps show as appearing later). If the type cannot be read, hide.
- Turning `hides_address` off while branches of the type exist needs step-up and a reason.

## Older releases on the new schema

Nothing is deployed. An old release would read `kind` as an enum that no longer exists: Prisma reads of RESTAURANT and GROCERY may still succeed as text, but writes casting to `"StoreKind"` fail, and any branch of a new type fails to read. It would also ignore the market switches and the document gate. Do not run an old release against the new schema; roll back by restoring the database with the old release.

## Limitations

- The hidden address can still be narrowed down by someone who probes coverage or distance-priced quotes.
- Icons are a fixed list; a new one needs a change in every client.
