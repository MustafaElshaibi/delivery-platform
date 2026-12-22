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

**Held work.** A refund stays REQUESTED (a PROCESSING one is not called again and still ages to UNKNOWN); the refund sweep queues it after the release. A payout never marked as sent is recorded in `settlement_payout_held_sends` and queued again after the release. A payout already marked as sent is not queued again by the hold: reconciliation reads it, and if the provider has nothing, "not found" with two people applies.

**Opening.** One person places a hold. A release is proposed with an evidence note (20 characters or more: what was compared, range, result) and approved by a different person, which releases every active hold and confirms the database the proposal was made for (changed meanwhile: `409 OUTGOING_IDENTITY_CHANGED`). Placing a hold cancels a pending proposal. There is no setting, switch or timeout that opens the gate. Four eyes are checked in the service and in the database (CHECKs and triggers); the rows are never deleted.

**Data.** Module `outgoing-money` owns `outgoing_money_holds`, `outgoing_money_release_proposals` (kept apart so a rejected or cancelled proposal stays in the history) and `confirmed_database_identities`. Payments and settlement import its gate and register what is waiting; it imports neither.

## Asked at the provider before a send that might be a repeat

The identity does not change when a file-system or virtual machine snapshot is started without archive recovery, when tables or rows are restored into the same database, or when a second point-in-time recovery reuses a timeline number. The gate stays open in those cases. The lead decided to close this at the provider, which is the authority on what it already executed, and not with an anchor outside the database. **Nothing that might be a repeat is sent before the provider was asked.** The lookup runs outside any transaction, only when the gate is open, and the transaction that follows checks the gate, state and version again.

| | When it is asked | Holds it | `NOT_FOUND` | Anything else |
|---|---|---|---|---|
| Refund | `REQUESTED` and created at least `payments.reconciliation.idempotencyReplayWindowSeconds` ago (younger: the provider still knows the key). `refundStatus` by our refund id | `SUCCEEDED`, `PENDING`, or `FAILED` with a reference: `PROCESSING` with reason `FOUND_AT_PROVIDER`, the answer applied, no call | the normal call | held, unchanged, asked again by the sweep |
| Payout | before every `initiate`, the first and a repeated one, whatever its age (no provider or key window is chosen). `status` by `payout:<id>` | `ACCEPTED`, `SUCCEEDED`, `FAILED`, `RETURNED`: marked as sent, audit `settlement.payout_found_at_provider`, the answer applied, no call | the mark and the call | held; never sent: in `settlement_payout_held_sends`, queued again no sooner than the reconciliation sweep interval; already marked: left to reconciliation |

- Recording what was found moves no money, so a hold placed meanwhile does not stop it.
- A found amount or currency that differs opens the existing mismatch case and is never a success. A refund found this way is dated from its creation, so it is past the window and never called again.
- A changed payout destination cancels a payout only after the provider said it holds nothing.
- A held lookup is logged once per worker process (`REFUND_LOOKUP_INCONCLUSIVE`, `PAYOUT_LOOKUP_INCONCLUSIVE`) and the work stays in the waiting count.
- A payout provider that cannot be asked by our key (`capabilities.status` false) cannot be used to send.
- An adapter's `NOT_FOUND` must be definitive: the platform sends on it. A search that may be incomplete answers `UNKNOWN`.

## What the system handles alone, and what needs the comparison

**Alone**, whether or not the gate noticed the restore: a provider refund or provider payout **whose row still exists** and was put back to an earlier state, when the worker or a person sends it again.

**Only by the comparison** of [runbook](../runbooks/backup-and-restore.md) step 6a, with the hold placed first:

- **A row that is missing** (created after the restore point). The money can be asked for again as a new refund or payout with a new id and key, which the provider has never seen.
- **A restored payout that a person or a rule closes instead of sending** (cancel, reject, cancel as unsent, terms changed at the request to execute, expiry). Those run in a request transaction and do not ask the provider; a replacement is a new id.
- **Manual and cash** payouts and refunds: there is no provider to ask.
- **Rows restored without their companions** (a refund without its attempt's counters, a payout without its ledger posting): the database refuses to record the provider's answer a second time. Nothing is sent, and a person has to repair it.

The three restores the identity does not notice (snapshot without recovery, restore into the same database, reused timeline) therefore no longer repeat a send of a surviving row; their missing rows still need the comparison. A hold placed before such a restore is lost with it, so place it in the restored database.

## Consequences

- The first start of a staging or production database is held until two people confirm it.
- A major upgrade, a failover or a move to a new server also holds. That is intended.
- The gate stops the sending; the lookup stops repeats of rows that survived. The system still cannot record an action the provider took for a row that is gone.
- Every first payout send, and every refund sent late, costs one provider read. While the provider cannot be read, they wait.
