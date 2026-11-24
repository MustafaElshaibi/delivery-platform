# ADR-0005: Transactional outbox, relay, and background jobs

- **Status:** Accepted; D-001 approved. **The guarantee statements are superseded by [ADR-0008](0008-outbox-delivery-guarantees.md)** (at-least-once delivery, fencing, lost-job sweeper).
- **Date:** 2026-11-24
- **Related:** plan §13; TR-A01, TR-B05, TR-B06

## Decision

```mermaid
sequenceDiagram
  participant UC as Use case (API)
  participant DB as PostgreSQL
  participant R as Outbox relay (worker)
  participant Q as BullMQ (Redis)
  participant C as Consumer (worker)
  UC->>DB: BEGIN; business change; INSERT outbox_messages; COMMIT
  loop every OUTBOX_POLL_INTERVAL_MS
    R->>DB: UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) SET lease
    R->>Q: add(job, { jobId: outbox.id })
    R->>DB: status = DISPATCHED
  end
  Q->>C: job
  C->>DB: BEGIN; INSERT processed_messages (consumer, id) ON CONFLICT DO NOTHING; handler; COMMIT
```

1. **Write.** `OutboxWriter.append(tx, …)` runs inside the business transaction. Payloads are minimal and contain no personal data. Consumers re-read current state from the database.
2. **Claim.** The relay leases rows for 30 s with `FOR UPDATE SKIP LOCKED`, so several worker instances never claim the same row. If a relay crashes, its rows become claimable again once the lease expires.
3. **Publish.** `queue.add(..., { jobId: outbox.id })` de-duplicates while the job is retained, which is 24 h for completed jobs.
4. **Failure.**
   - A failed publish is retried with exponential backoff, from 1 s up to a 5-minute cap.
   - After 10 attempts the row is marked `FAILED` for manual review (runbook `docs/runbooks/outbox-and-queues.md`).
   - BullMQ jobs get 8 attempts with exponential backoff. Failed jobs are kept for 14 days.
5. **Consume.**
   - Delivery is at least once. Each handler has a stable `consumer` name.
   - `ProcessedMessages.runOnce` commits the handler's database writes and the de-duplication marker atomically.
   - Handlers with external side effects pass `messageId` to the provider as its idempotency key.
6. **Timers that affect business state** (offer expiry, order expiry) store `expires_at` in PostgreSQL. A BullMQ delayed job is the fast path, and a periodic database sweeper is the safety net (TR-B05). These are implemented with the features in Phases 4 and 6.
7. **Redis** runs with AOF persistence and `maxmemory-policy noeviction`. It is never the source of truth.

## Consequences

- Business changes and their events cannot diverge.
- Latency between commit and handler execution is about one poll interval (1 s by default). LISTEN/NOTIFY can lower this later if needed.
- Ordering between events of the same aggregate is not guaranteed. Handlers must tolerate reordering by reading current state.
