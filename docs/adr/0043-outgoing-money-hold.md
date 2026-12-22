# ADR-0043: A hold on outgoing provider money that notices a restored database

- **Status:** Accepted (T-PAYMENT-008, 2026-12-22). Design fixed by the technical lead.
- **Builds on:** [ADR-0036](0036-payment-aggregate-and-lifecycle.md) (refunds), [ADR-0038](0038-posting-rules-settlements-and-payouts.md) (payouts), [ADR-0024](0024-backups-and-recovery.md) (restore).

## Problem

After a restore, refunds and payouts the provider already executed can stand as REQUESTED or APPROVED again, and the worker would send them again. A flag kept in the database is lost by the restore itself.

## Decision

Refund and payout calls ask `OutgoingMoneyGate`. It is **held** (causes, stable codes) when:

| Cause | When |
|---|---|
| `DATABASE_IDENTITY_CHANGED` | `system_identifier : timeline_id : database oid` differs from the last confirmed one (every environment) |
| `DATABASE_IDENTITY_UNCONFIRMED` | nobody ever confirmed this database (staging and production; development and test count it as confirmed) |
| `MANUAL_HOLD` | a person placed a hold |
| `STATE_UNDETERMINABLE` | the state cannot be read |

A new cluster changes the identifier, point-in-time recovery and promotion change the timeline, a dump restored into a new database changes the oid. The timeline is read from the current WAL position (`pg_walfile_name(pg_current_wal_insert_lsn())`), not from `pg_control_checkpoint()`, which keeps the old timeline after a standby promotion until the next checkpoint. The functions are executable by the runtime role on PostgreSQL 18 (no SECURITY DEFINER function).

**Where.** Only `RefundExecutionService.prepare` and `PayoutProviderService.prepareCall`, inside the transaction that prepares the call, after its row locks, holding the advisory lock `outgoing-money-gate` shared. Placing or releasing a hold takes it exclusively: once "hold placed" has returned, no new call is prepared. Calls prepared before it finish and are recorded. Reads, webhooks, reconciliation, checkout sessions and incoming payments do not ask. A unit test fails if another file in payments or settlement calls a provider refund or payout initiate.

**Held work.** A refund stays REQUESTED (a PROCESSING one is not called again and still ages to UNKNOWN); the refund sweep queues it after the release. A payout never marked as sent is recorded in `settlement_payout_held_sends` and queued again after the release. A payout already marked as sent is not called again: reconciliation reads it, and if the provider has nothing, "not found" with two people applies. A later call could fall outside the provider's key window.

**Opening.** One person places a hold. A release is proposed with an evidence note (20 characters or more: what was compared, range, result) and approved by a different person, which releases every active hold and confirms the database the proposal was made for (changed meanwhile: `409 OUTGOING_IDENTITY_CHANGED`). Placing a hold cancels a pending proposal. There is no setting, switch or timeout that opens the gate. Four eyes are checked in the service and in the database (CHECKs and triggers); the rows are never deleted.

**Data.** Module `outgoing-money` owns `outgoing_money_holds`, `outgoing_money_release_proposals` (kept apart so a rejected or cancelled proposal stays in the history) and `confirmed_database_identities`. Payments and settlement import its gate and register what is waiting; it imports neither.

## What it does not notice

The identity is unchanged, so **the gate stays open**, when:

- a copy of the data directory (file system, volume or virtual machine snapshot) is put back and started **without** archive recovery;
- tables or rows are restored **into the same database** (`pg_restore --clean` into the existing database, a data-only load, hand edits);
- a second point-in-time recovery reuses a timeline number because the archive no longer holds the history of the first.

In these cases a person must place the hold before the worker starts ([runbook](../runbooks/backup-and-restore.md), step 6a). A hold placed before such a restore is lost with it, so place it in the restored database.

## Consequences

- The first start of a staging or production database is held until two people confirm it.
- A major upgrade, a failover or a move to a new server also holds. That is intended.
- The gate stops the sending; it does not tell what was already sent. The comparison with the provider stays a human task, and the system still cannot record an action the provider took without the restored row.
