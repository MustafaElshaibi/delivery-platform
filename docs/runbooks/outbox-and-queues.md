# Runbook: outbox backlog, failed outbox rows, and failed jobs

Design: [ADR-0005](../adr/0005-outbox-and-jobs.md).

## Symptoms

- Notifications or realtime updates are late, or not arriving at all, while orders still save correctly.
- An alert fires on the oldest `PENDING` outbox row (more than 2 minutes) or on `FAILED` outbox rows (more than 0). These alerts are planned in T-OPS-002.

## Diagnose

```sql
-- backlog and age
SELECT status, count(*), min(created_at) AS oldest FROM outbox_messages GROUP BY status;
-- rows that keep failing to publish
SELECT id, event_type, attempts, last_error, available_at
  FROM outbox_messages WHERE status IN ('PENDING','FAILED') AND attempts > 0
 ORDER BY created_at LIMIT 50;
```

| Finding | Likely cause | Action |
|---|---|---|
| Many `PENDING`, `attempts = 0` | The worker is not running | Check the worker process or container and its logs. Restart it. |
| `PENDING` rows with `last_error` set to a Redis error | Redis is unreachable | Restore Redis. The relay drains the backlog on its own. |
| `FAILED` rows | 10 publish attempts were exhausted | Fix the cause, then requeue (below) |
| BullMQ failed-set growing | A consumer handler is failing | Inspect failed jobs (admin DLQ tool planned in T-NOTIFY-006). Fix the handler, then retry. |

## Requeue failed outbox rows (after fixing the cause)

```sql
UPDATE outbox_messages
   SET status = 'PENDING', attempts = 0, available_at = now(), locked_until = NULL
 WHERE status = 'FAILED' AND id = ANY(:ids);
```

Re-publishing is safe:

- BullMQ de-duplicates on `jobId` (the outbox ID) for 24 h.
- Consumers de-duplicate through `processed_messages`, so a handler never runs twice for the same message.

On a shared environment, record who requeued which rows and why in the incident ticket.

## Retry failed BullMQ jobs

The admin tooling is planned. Until it exists, use a one-off script with the BullMQ API from the worker image, `queue.getFailed()` and then `job.retry()`. The consumer de-duplication described above still applies.
