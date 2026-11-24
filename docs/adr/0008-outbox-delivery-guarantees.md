# ADR-0008: Outbox delivery guarantees (supersedes parts of ADR-0005)

- **Status:** Accepted
- **Date:** 2026-11-24 (session 2)
- **Supersedes:** the guarantee statements in ADR-0005. Its overall design still stands.

## Context

The session 1 report claimed that "each handler runs at most once per event". Reviewed against the code, that claim is **false** as stated.

What was actually true:

- Database effects that commit in the same transaction as the `processed_messages` marker happen exactly once per (consumer, message).
- Handler *code* can still run more than once. For example, the transaction can roll back after the handler has already called an external provider.

The review also found the following defects:

| Scenario | Session 1 behaviour | Defect? |
|---|---|---|
| Crash between BullMQ `add` and marking the row `DISPATCHED` | The row is re-published after the lease expires; `jobId` de-duplication prevents a second job | OK |
| Redis loses the job after the row is marked `DISPATCHED` | **The event is lost silently.** Nothing re-dispatches it. | **Yes** |
| Relay A's lease expires while it is still publishing, and relay B takes over | A's failure path could overwrite B's `DISPATCHED` with `PENDING` | **Yes** (re-publish was harmless, but state was corrupted) |
| Handler crashes after an external side effect | The job is retried, so the side effect repeats | Inherent. Must be designed for, not hidden. |
| Ordering | No ordering guarantee, and no version for consumers to detect stale events | Gap |
| Retention | Rows and markers were never cleaned up | Gap |

## Decision

**The system guarantees at-least-once delivery and idempotent processing. Nothing is claimed to be exactly-once, except database effects committed together with a consumer marker.**

1. **Fencing.** Each claim sets `lease_token`. `markDispatched` and `recordFailure` update only `WHERE lease_token = <mine>`, so a stale relay cannot change the new owner's outcome.
2. **Consumer confirmation and lost-job sweeper.**
   - After every handler succeeds, the consumer sets `processed_at`.
   - Every 60 s the relay re-dispatches rows that are `DISPATCHED`, unconfirmed and older than 15 min.
   - It does this at most 3 times, then parks the row as `FAILED` for review.
   - Re-publishing is safe because `jobId` de-duplicates any job that still exists, and consumers are idempotent.
3. **Two handler kinds** (`EventHandlerRegistry`):
   - `transactional`: database-only. Runs inside `ProcessedMessages.runOnce`, so its effects commit exactly once per (consumer, message).
   - `external`: providers such as SMS, push, email and payment. It must be idempotent through its own state; for example, a verification challenge that records whether its code was sent. It also passes a stable idempotency key to providers that support one. **A duplicate SMS or push is possible and accepted.**
   - Payments with an unknown outcome are never retried blindly. They are reconciled with the provider (ADR in Phase 8).
4. **Ordering.**
   - `aggregate_version` is stored with each event and sent as a decimal string.
   - Consumers that apply state must ignore versions older than the one they last applied.
   - Consumers that only notify should re-read the current state.
5. **Clock.** Every lease, backoff and retention comparison uses the database's `now()`.
6. **Retention:**
   - Confirmed outbox rows are deleted after 7 days.
   - `processed_messages` markers after 30 days, so a re-dispatched event is still recognised.
   - Expired idempotency records are deleted.
   - Deletion runs in batches of 1,000 during relay maintenance.
7. **Visibility.** `FAILED` rows and BullMQ's failed set are inspected per the runbook `docs/runbooks/outbox-and-queues.md`. An admin UI is planned in T-NOTIFY-006.

## Evidence

`test/integration/outbox.int-spec.ts` covers:

- a rolled-back transaction produces no event;
- re-publishing does not create a duplicate job;
- a lost job is re-dispatched and then parked;
- a consumer confirmation stops the re-dispatch;
- three concurrent relays each publish every one of 120 rows exactly once;
- a stale lease is fenced;
- backoff uses the DB clock and ends in `FAILED`;
- a lease is recovered after a crash.

`platform-data.int-spec.ts` covers the two handler kinds.

## Consequences

- Duplicate external notifications are possible after crashes. Providers' idempotency keys reduce them where supported.
- Latency on the lost-job path is up to about 16 min. That path only triggers after Redis data loss.
