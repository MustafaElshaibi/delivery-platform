# ADR-0029: Data retention runs

- **Status:** Accepted
- **Date:** 2026-12-07 (session 44b)
- **Implements:** D-023; T-OPS-006 (first category)

## Decision

- **Periods are policies** (`retention.<category>`, ADR-0012), so country and market overrides, history and audit come from the existing mechanism.
- **The owning module deletes its own rows.** It implements `RetentionTarget` (`platform/retention`); the `retention` module decides periods and whether deleting is allowed, and records runs. Registration mirrors the event handler registry.
- **Legal holds are checked in SQL** through the function `retention_hold_active`, the one contract targets share with the `retention_holds` table. A shared advisory lock per batch and an exclusive one for hold changes close the race between placing a hold and a delete in flight.
- **Production is off by default** (`RETENTION_PRODUCTION_PURGE_APPROVED`), enforced where rows are deleted, not in the scheduler.
- **No manual purge.** Only the scheduled worker job deletes.

## Consequences

A new category needs a target, a policy and texts; no change to run records or holds. A courier who changes market takes their old pings to the new market's period and holds; an account hold covers them regardless.
