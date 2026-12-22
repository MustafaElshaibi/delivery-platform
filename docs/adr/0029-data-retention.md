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

## Further categories (2026-12-22)

- Notification content, verification message addresses and latest courier positions are ordinary targets. Erased notifications are left out of the list, so no client needs to change.
- **Audit rows:** `purge_audit_logs(cutoff)` (all rows before a date, no holds, callable by the runtime role) is replaced by `purge_audit_log_batch(cutoff, limit)`, which carries an allow-list of security and profile-view actions, the 365-day floor, legal holds and open cases inside the function. An allow-list, not a deny-list: a new audit action is kept until someone decides otherwise. A separate database role for the job was not introduced (deployment change).
- **Webhook payloads:** holds now follow the market and customer of the matched attempt or refund (country and market holds were ignored before); unmatched events are kept by any country or market hold, and evidence of an unresolved reconciliation case is not erased.
