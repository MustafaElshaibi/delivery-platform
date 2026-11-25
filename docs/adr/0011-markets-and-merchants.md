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

### Decision

- **Merchant organisation vs branch.** `merchants` is the commercial party (status `PENDING_REVIEW → ACTIVE | REJECTED`, `ACTIVE ⇄ SUSPENDED`; `REJECTED` is final) in one market. `stores` are physical branches (status `ACTIVE | PAUSED | CLOSED | SUSPENDED`, kind, delivery mode D-014, inventory mode D-010, prep time, minimum order, busy mode). A branch's city must be in the merchant's market (service check + trigger). New branches start `PAUSED`.
- **Admin-only settings:** delivery mode and inventory mode (they change dispatch, fee ownership and reservations). Platform suspension can only be lifted by staff and returns the branch to `PAUSED`.
- **Opening hours** are minutes from local midnight in the city's time zone; an interval with `closes ≤ opens` runs past midnight. `openNow` is computed by a pure domain function in a fixed order: merchant status → branch status → temporary closure → busy mode → hours.
- **Memberships:** `merchant_members` (OWNER, MANAGER, STAFF) with `all_branches` or listed branches (`merchant_member_stores`). OWNER always covers all branches (CHECK). Capabilities come from a code-defined map per role; call sites check capabilities, never role names.
- **Access check** (`MembershipAccess`, the only authority, re-evaluated on every request): not a member, removed, rejected merchant or branch outside scope → **404**; member without the capability → 403 `FORBIDDEN`; suspended merchant → read-only (403 `MERCHANT_NOT_ACTIVE` on writes).
- **Derived `MERCHANT` role.** Identity must not depend on the merchants module, so an active membership grants an account-level `MERCHANT` role that only allows a `MERCHANT_WEB` session (permission `merchant.portal`, no data access). It is granted and revoked only through `MerchantAccountCommands` inside the membership transaction (per-user advisory lock), never through the role endpoints (`DERIVED_ROLES`, refused by validation). When the last membership ends, the role is removed and the user's merchant-web sessions are revoked.
- **Invitations:** 32-byte random token, only its SHA-256 stored; expiry `MERCHANT_INVITATION_TTL_HOURS` (default 72); single use by conditional update; a new invitation for the same email revokes the previous one; bound to the email (a signed-in account must match). **Delivery:** no email provider exists yet (D-019), so the token is returned once to the inviter, who passes it on. Consequently **accepting does not mark the email verified** (D-002b principles applied to email). When an email provider exists, invitations can be delivered by the worker like reset codes, and acceptance may then verify the address.
- **Owners:** platform staff invite the first OWNER; owners invite only MANAGER and STAFF; the last active OWNER cannot be removed (per-merchant advisory lock).
- **Catalog scope:** products belong to branches (plan ERD). A merchant-level shared catalog is possible future work.

### Consequences

- Merchant data is never reachable through a global role: platform staff use `/admin/*` (`merchants.manage`), members use `/merchant/*` with membership checks.
- Tests that delete users must delete memberships first (identity suite, Playwright global setup).
