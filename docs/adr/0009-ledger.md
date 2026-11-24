# ADR-0009: Minimal double-entry ledger

- **Status:** Accepted (engine only). The chart of accounts and business postings wait for D-011 and D-012.
- **Date:** 2026-11-25 (session 7)
- **Implements:** D-013 (immutable, balanced, idempotent posting, reversals), T-LEDGER-001
- **Related:** ADR-0007 (database roles), D-003 (BIGINT minor units)

## Context

Cash-first delivery (D-018) creates money obligations the moment a delivery completes: courier custody of customer cash, merchant receivables and commission. These must be recorded atomically with the business change, can never be edited, and must always balance. Application checks alone are not enough, because one bug or one raw query could corrupt the books.

## Decision

A `ledger` module (`apps/api/src/modules/ledger`) owns three tables. **The invariants are enforced by PostgreSQL**; the application repeats them only to return clear errors.

| Table | Purpose |
|---|---|
| `ledger_accounts` | One account per (code, owner type, owner, currency), with its normal side. `PLATFORM` accounts have no owner; every other account has exactly one. |
| `ledger_transactions` | One business event. `UNIQUE (source_type, source_id, kind)` is the idempotency key. `reverses_id` (unique) links a reversal to its original. |
| `ledger_entries` | Debit/credit lines. `amount_minor > 0` (BIGINT); the direction carries the sign. |

### Invariants and where they are enforced

| Invariant | Database | Application |
|---|---|---|
| Σ debits = Σ credits per currency, at least 2 entries | Deferred constraint triggers on transaction insert **and** on every entry insert (checked at COMMIT) | `validatePosting` (`LEDGER_UNBALANCED`) |
| Entry currency equals the account currency | Composite FK `(account_id, currency) → ledger_accounts (id, currency)` | `LEDGER_CURRENCY_MISMATCH` |
| No entries added to a committed transaction | `BEFORE INSERT` trigger: the parent's `created_txid` must equal `txid_current()`. `created_txid` is always stamped by a trigger, so the caller cannot forge it. | Writes happen in one call |
| Immutable | Runtime role has only SELECT and INSERT (explicit REVOKE, because default privileges grant full DML). Triggers also reject UPDATE, DELETE and TRUNCATE for every role, including the owner. Only DDL by the table owner or a superuser (in practice, a migration) can disable the triggers; the runtime role cannot (tested). | No update API |
| A transaction is reversed at most once; a reversal cannot be reversed | Unique `reverses_id`, plus a `BEFORE INSERT` trigger | `reverse()` replays the existing reversal; `LEDGER_REVERSAL_NOT_REVERSIBLE` |
| Idempotent posting | Unique `(source_type, source_id, kind)` | Insert with `ON CONFLICT DO NOTHING` (Prisma `createManyAndReturn` + `skipDuplicates`). An identical replay returns the original (`replayed: true`); different lines are `LEDGER_POSTING_CONFLICT`. Concurrent identical posts wait for the winner instead of failing. |
| One account per identity | Unique `(code, owner_type, owner_id, currency)` plus partial unique `(code, currency) WHERE owner_id IS NULL` for platform accounts | `ensureAccount` is idempotent; a different normal side is `LEDGER_ACCOUNT_MISMATCH` |
| Money is exact | BIGINT; CHECKs on currency format | `bigint` only; non-bigint amounts rejected |

### API (module-internal, no HTTP yet)

`LedgerService` (exported through `ledger.public.ts`):

- `ensureAccount(tx, spec)`
- `post(tx, { kind, sourceType, sourceId, lines, description?, metadata? })`
- `reverse(tx, { transactionId, reason })`
- `getTransaction(id)`, `balance(accountId)`. Balances are signed by the account's normal side.

Every write takes the caller's transaction client, so a posting commits or rolls back with the business change that caused it. The idempotent replay relies on READ COMMITTED (the Prisma default).

## Consequences

- **Remaining tampering surface.** Every DML path is blocked for every role. The owner or a superuser can still bypass the triggers with DDL (`ALTER TABLE … DISABLE TRIGGER`, `session_replication_role = replica`). Keep the owner credentials limited to the migration step, and review any migration that touches ledger tables.

- **Test data is permanent.** Not even the owner can delete or truncate ledger rows in the test database, so tests use fresh owners, codes and source ids. Only dropping the schema clears them. This is deliberate.
- **Prisma cannot model `NULLS NOT DISTINCT`.** The first migration used such an index; a drift probe showed Prisma would rename or drop it. Migration `ledger_guards` replaced it with an ordinary unique (declared in `schema.prisma`) plus a partial unique index for platform accounts, which Prisma ignores, as for addresses. Run `prisma migrate dev --create-only` as a drift probe after any hand-written index.
- **The balance check is O(entries) per entry at commit.** This is negligible at the 100-line posting limit.
- **Not decided here:** account codes, which postings each business event makes, commission and fee ownership, settlement periods and statements. These remain D-011 and D-012 and need accounting review before commercial launch (D-013 condition).
- An earlier note gave account codes such as `courier_cash_in_hand:{courier}`. In the implementation the owner is a separate column and the code is just the purpose, for example `courier_cash_in_hand`.
