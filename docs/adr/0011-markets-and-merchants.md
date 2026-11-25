# ADR-0011: Markets (settlement regimes), merchants, branches and scoped memberships

- **Status:** Accepted
- **Date:** 2026-11-25 (session 10)
- **Implements:** D-004 (configurable markets), D-022 (onboarding), D-014 (delivery modes), D-017 (scoped roles)

## Part 1 — Markets

### Context

Yemen has more than one rial regime: the same ISO code `YER` can mean money that must not be added together or settled together. D-004 asks for a lightweight market identifier that keeps incompatible balances apart, without a foreign-exchange engine and without hard-coding a launch city.

### Decision

- **`currencies`** (owner: geo): ISO 4217 reference data (`code`, `exponent`). Seeded with YER, SAR, USD (exponent 2). Reference data, not commercial values.
- **`markets`** (owner: geo): `code`, `name`, `currency_code`, `cash_rounding_minor` (D-003a; YER markets initially 100), `status`. Managed through `/admin/geo/markets` (`geo.manage`, audited).
- **Cities belong to a market** (`cities.market_id`, fixed once created). Service-area lookups return the market so orders can snapshot it.
- **Ledger:** `ledger_accounts.market_id` and `ledger_transactions.market_id`. Database rules:
  - an account's currency equals its market's currency (trigger);
  - every entry's account is in the transaction's market (trigger), so one transaction never mixes markets;
  - account uniqueness includes the market (owned accounts: unique index; platform accounts: partial unique index).
- **Legacy rows:** "market required" is a `CHECK … NOT VALID` on cities, ledger accounts and ledger transactions. Every new or updated row must have a market. Rows created before this migration exist only in dev/test databases; ledger rows are immutable and cannot be backfilled, so they keep `NULL`. `LedgerService.reverse` refuses to reverse such legacy transactions.
- `LedgerService.post` requires `marketId` and checks every line's account market (`LEDGER_MARKET_MISMATCH`) before the database does.

### Consequences

- Orders, payment obligations, financial snapshots, postings and settlements (Phases 4–8) carry `market_id`; settlements are per party, market and currency.
- Changing a market's cash rounding affects future orders only (orders snapshot it).
- Before production, the `NOT VALID` constraints can be validated (`ALTER TABLE … VALIDATE CONSTRAINT`) on a database that never had legacy rows.

## Part 2 — Merchants, branches and memberships

See the section added with the merchant implementation below.
