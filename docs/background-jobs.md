# Background jobs, outbox, and scheduled work

> Design: [ADR-0005](adr/0005-outbox-and-jobs.md). Operations: [`runbooks/outbox-and-queues.md`](runbooks/outbox-and-queues.md). Source: plan §13.

## Implemented (Phase 1, T-FOUND-009)

| Component | File | Behaviour |
|---|---|---|
| `OutboxWriter` | `platform/messaging/outbox.writer.ts` | `append(tx, event)` inside the business transaction |
| `OutboxRelayService` | `platform/messaging/outbox-relay.service.ts` | Polls every `OUTBOX_POLL_INTERVAL_MS`. Claims up to `OUTBOX_BATCH_SIZE` rows with `SKIP LOCKED` and a 30 s lease, publishes, then marks them `DISPATCHED`. Backoff runs from 1 s up to 5 min. A row becomes `FAILED` after 10 attempts. |
| `BullMqIntegrationEventPublisher` | `platform/messaging/publisher.ts` | Queue `integration-events`. `jobId` is the outbox ID. 8 attempts with exponential backoff. Completed jobs are kept 24 h and failed jobs 14 days. |
| `IntegrationEventsConsumer` | `platform/messaging/integration-events.consumer.ts` | BullMQ worker with concurrency 10. Dispatches each job to its registered handlers. Graceful close on shutdown. |
| `ProcessedMessages` | `platform/messaging/processed-messages.ts` | Exactly-once database effects per `(consumer, messageId)` |
| `EventHandlerRegistry` | `platform/messaging/event-handler.registry.ts` | Modules register handlers in the worker process |

Verified by `test/integration/outbox.int-spec.ts` and `platform-data.int-spec.ts`:

- a rolled-back transaction emits no event;
- each event is published once;
- re-publishing a row does not duplicate the job;
- 120 rows drained by 3 concurrent relays are each published exactly once;
- failure handling applies backoff and then marks the row `FAILED`;
- rows whose lease expired are recovered;
- handlers run once per message, and a failed handler is retried. Verification code sends are the exception: provider refusals and timeouts do not fail the job (ADR-0026).

## Implemented: orders (session 12, T-ORDER-006, D-006)

| Component | File | Behaviour |
|---|---|---|
| Outbox events | `ordering/application/order.service.ts`, `order-lifecycle.ts` | `order.placed` (payload: orderId, storeId, acceptanceDeadline, reminderAt) and one event per transition: `order.accepted`, `order.rejected`, `order.cancelled`, `order.expired`, `order.preparing`, `order.ready` (payload: orderId, storeId, from, to, reasonCode). PII-free. |
| `OrderDeadlineScheduler` | `ordering/infrastructure/order-deadlines.ts` | External handler for `order.placed`: adds a delayed job to queue `order-deadlines` at the acceptance deadline + 1 s, jobId `expire-<orderId>` (BullMQ forbids `:`), and a `remind` job at `reminder_at` + 1 s, jobId `remind-<orderId>`, so redelivery adds nothing |
| `OrderDeadlineConsumer` | same | BullMQ worker (concurrency 5): `expire` runs `OrderLifecycle.expireOne`, `remind` runs `OrderReminders.remindOne` (both conditional, idempotent) |
| `OrderDeadlineSweeper` | same | Every `ORDER_SWEEP_INTERVAL_SECONDS` (30 s): expires every `PLACED` order past its deadline, then expires overdue amendments, then sends due reminders (oldest first, 100 a pass), whatever happened to the jobs. Sweeps never overlap |

PostgreSQL deadlines are the source of truth: a merchant accept after the deadline is refused by the API (409 `ACCEPTANCE_DEADLINE_PASSED`) and by the `orders_guard` trigger, even if no job has run yet. The reminder (T-ORDER-016) is sent at most once per order: `order_reminders` and the outbox event `order.acceptance_reminder_due` are written in one transaction under the order's row lock ([order lifecycle](order-lifecycle.md#reminder-to-the-store-d-006-d-116-t-order-016)). Its only external handler is the notification consumer.

An order for a later time (T-ORDER-011) uses the same jobs with its own snapshotted `acceptance_deadline` and `reminder_at`; its delivery's `dispatch_at` may be days ahead, so the delayed `dispatch-<deliveryId>` job and the dispatch sweeper start the search then. No new queue or job.

## Implemented: dispatch (session 13, T-DELIVERY-004, D-008)

| Component | File | Behaviour |
|---|---|---|
| Outbox events | `delivery/application/*.ts` | `delivery.created` (dispatchAt), `delivery.offered` (offerId, expiresAt), `delivery.assigned`, `delivery.escalated`, one per courier transition (`delivery.at_store`, `delivery.picked_up`, `delivery.en_route`, `delivery.delivered`, `delivery.failed`, `delivery.searching` after a release), `delivery.incident_resolved` |
| `DispatchScheduler` | `delivery/infrastructure/dispatch-jobs.ts` | Handlers for `delivery.created` and `delivery.offered`: delayed jobs on queue `delivery-dispatch` with ids `dispatch-<deliveryId>` and `offer-<offerId>` |
| `DispatchConsumer` | same | Starts the search / expires the offer (conditional, idempotent) |
| `DispatchSweeper` | same | Every `DISPATCH_SWEEP_INTERVAL_SECONDS` (30): starts due deliveries, expires overdue offers, re-offers idle searches |
| `CashReconciliationSweeper` | worker (delivery) | Every `CASH_RECONCILIATION_INTERVAL_MINUTES` (60), first run one interval after start: records the previous local day (courier's city) of every courier with cash, once (unique key; recorded days skipped). Flags overdue per policy `courier.cash_remittance`; never posts (T-SETTLEMENT-003) |

## Implemented: transactional email (session 44, T-NOTIFY-004, ADR-0026)

| Event | Handler (worker) | Email |
|---|---|---|
| `identity.verification_requested` | `VerificationCodeSender` | Email verification, change, password recovery and invitation-acceptance codes |
| `merchants.invitation_created` | `MerchantInvitationEmailSender` | Invitation code and link; skipped if accepted, replaced or expired |
| `identity.staff_invited` | `AccountEmailSenders` | New staff account, link to set a password |
| `identity.account_notice` | `AccountEmailSenders` | Password changed or reset, email changed (to the former address) |

## Implemented: removing deleted files (T-MERCHANT-008, ADR-0022)

| Event | Handler (worker) | Effect |
|---|---|---|
| `files.file_deleted` (payload: fileId) | `FileBytesRemoval` (`files/infrastructure`), consumer `files.remove-deleted-object` | Deletes the object of a file whose status is DELETED, from either bucket. Written in the same transaction as the status by `DELETE /files/:id` and by a staff picture takedown. Idempotent (a missing object is fine); a storage error fails the job, which is retried and parked like any other |

## Implemented: retention (session 44b, T-OPS-006)

`RetentionJob` (worker): BullMQ job scheduler `retention-nightly` on queue `retention`, concurrency 1. See [retention](retention.md).

## Implemented: payment reconciliation (T-PAYMENT-005, ADR-0036)

`PaymentReconciliationJob` (worker): every `payments.reconciliation.sweepSeconds` it opens cases for stuck attempts and refunds, then checks due cases. Cases are claimed with `SKIP LOCKED` and a 300 s lease, so several workers give one check per case; the provider is called outside any transaction. See the [runbook](runbooks/payment-reconciliation.md).

## Implemented: support ticket closing (T-SUPPORT-001, ADR-0040)

`TicketCloseJob` (worker): every hour, closes RESOLVED tickets whose reopen window (policy `support.tickets`, per market) has passed, in batches of 100 claimed with `FOR UPDATE SKIP LOCKED`, each with its history and audit rows in the same transaction.

## Planned jobs

| Job | Trigger | Phase / task | Notes |
|---|---|---|---|
| Offer expiry and next candidate | Delayed job per offer plus a 30 s sweeper | P6, T-DELIVERY-004 | D-008 |
| Reservation expiry (online payment window) | Delayed job plus sweeper | P4/P8 | D-010 |
| Courier heartbeat timeout (auto-release before pickup) | Repeatable job, 30 s | P6 | |
| Notification channel sends | Outbox consumer, then per-channel jobs | P7 | Retries and DLQ |
| Ledger posting per order or payment event | Outbox consumer | P8 | Idempotent by source event |
| Settlement generation | Repeatable, per period | P8 | D-011 |
| Remaining retention purges (notifications, audit logs) | Nightly repeatable | P10, T-OPS-006 | D-023. Audit purge uses `app.audit_retention_purge`. |
| Outbox housekeeping (delete `DISPATCHED` rows after 7 days) | Nightly | P10 | |

## Rules (plan §13.3)

Operations staff and super admins can review `FAILED` outbox messages at
`/api/v1/admin/failed-jobs` and retry one with an audited reason. The list and detail
return metadata only: payload, headers, and provider errors are withheld because they
may contain private data. A retry claims the row in PostgreSQL, resets its relay attempts,
and requeues a retained failed `integration-events` job with the same outbox ID. A second
or concurrent retry receives `FAILED_JOB_ALREADY_RETRIED`. The worker parks an integration
event after BullMQ exhausts its attempts. `OUTBOX_MAX_ATTEMPTS` configures the relay limit.

- Use exponential backoff with bounded attempts. Distinguish transient from permanent errors; permanent errors fail fast.
- Never retry a payment or refund without the provider's idempotency key.
- Job payloads contain IDs and minimal data. No secrets and no personal data.
- **Monitoring** (T-OPS-002):
  - queue depth;
  - age of the oldest waiting job;
  - age of the oldest `PENDING` outbox row;
  - count of `FAILED` outbox rows;
  - BullMQ failed-set size.
