# Data retention

> Decision: D-023 (an **initial technical policy**, legal confirmation pending). Design: [ADR-0029](adr/0029-data-retention.md). Task: T-OPS-006.

## What is purged

| Category | Table (owner) | Default | Age measured by | Policy key |
|---|---|---|---|---|
| `courier_location_pings` | `courier_location_pings` (delivery) | 30 days (7–3650) | `received_at` (server clock) | `retention.courier_location_pings` |
| `payment_webhook_payloads` | `payment_webhook_events.payload` (payments) | 90 days (7–3650), PLATFORM scope only (events carry no market) | `received_at` | `retention.payment_webhook_payloads` — the payload is set to NULL (erased); the event row, its sha256 and its outcome are kept |

Financial, audit and order history rows have no purge. The latest courier position and delivery records are not touched.

**Outside this framework** (technical records, purged by the outbox relay's maintenance, not gated by the production flag and not covered by legal holds): confirmed outbox rows (7 days), processed-event markers (30 days), idempotency responses (72 h).

**Support tickets** (`support_tickets`, `support_ticket_messages`, `support_ticket_events`, T-SUPPORT-001) hold personal data: the requester's account and whatever people write in subjects, messages and notes. **No period is decided (D-023) and nothing is deleted**: messages and history are append-only and tickets cannot be deleted. A purge or anonymisation needs an owner-approved period and a migration that provides a controlled path, as `purge_audit_logs` does. Copies of the text also live for 72 h in the idempotency responses above. Audit rows, outbox events and notifications about tickets carry ids and numbers only.

**Reviews** (`reviews`, `review_revisions`, T-REVIEW-001) hold personal data: the customer, the courier they rated and free text. **No period is decided (D-023) and nothing is deleted**: there is no customer delete, reviews cannot be deleted and earlier versions are append-only. Hiding a review removes it from view, not from storage. A purge or anonymisation needs an owner-approved period and a migration that provides a controlled path. Review responses (with the comment) also live 72 h in the idempotency responses.

## Periods

Periods are business policies (ADR-0012): versioned, audited, overridable at `PLATFORM`, `COUNTRY` and `MARKET`, edited on the Admin **Policies** page. Changing one needs `retention.manage` and recent authentication. A ping follows the market of its courier's **current** profile; a ping of no known courier follows the platform value.

## Legal holds

- Scope: the whole platform, a country, a market or one account; for one category or all.
- While a hold is active nothing it covers is deleted. Holds are checked inside each delete statement, and placing one waits for batches in flight, so no delete after the hold is placed can miss it.
- Rows are never edited or deleted (trigger); the only change is releasing once, which needs recent authentication. Placing and releasing are audited.

## Runs

- The worker runs nightly (BullMQ job scheduler `retention-nightly`, `RETENTION_SCHEDULE_CRON`, default `0 1 * * *` UTC), in batches of `RETENTION_BATCH_SIZE` (1000). Rows are claimed with `SKIP LOCKED`, so overlapping runs are safe.
- Every run is a `retention_runs` row: mode, trigger, status, eligible / held / deleted counts, per-market details. Counts are taken when the run starts.
- A purge that deletes something writes an audit row `retention.purged`.
- A run left `RUNNING` by a dead process is marked `FAILED` after 6 hours, by the next run.
- There is no manual purge endpoint. A **dry run** (Admin → Data retention) counts and deletes nothing.

## Production

`RETENTION_PRODUCTION_PURGE_APPROVED` defaults to `false`: in `NODE_ENV=production` the nightly run records `BLOCKED` with its counts and deletes nothing. Set it to `true` in the **worker and API** environment only after the legal review of D-023. Development, test and staging purge.

## Admin API (`/api/v1/admin/retention`)

| Method and path | Permission |
|---|---|
| `GET /` (effective periods, `purgeAllowed`) | `retention.read` |
| `POST /dry-runs`, `GET /runs`, `GET /holds` | `retention.read` |
| `POST /holds` | `retention.manage` |
| `POST /holds/{holdId}/release` | `retention.manage` + recent authentication |

`retention.read`: Operations and SUPER_ADMIN. `retention.manage`: SUPER_ADMIN.

## Adding a category

Implement `RetentionTarget` in the module that owns the table (exclude held rows with `retention_hold_active(...)`), register it from a module loaded by both the API and the worker, add it to `RETENTION_CATEGORIES`, and add its `retention.*` policy and texts.

## Not done (T-OPS-006 remainder)

Notification payloads (90 days), audit logs (2 years, through `purge_audit_logs`), removal of unneeded latest courier positions, anonymisation of deleted accounts, and, if the owner requires it, a second-person approval for releasing holds or enabling production purges (open question under D-023 in [open-decisions](open-decisions.md)).

- **Courier nomination phone numbers** (`merchant_courier_nominations.phone`, T-DELIVERY-011) are kept, including for declined, revoked and expired nominations of people without an account. No period is approved, so nothing purges them. Merchants see them masked until the person accepts; audit and outbox rows never carry them.

## Courier position shown to customers (T-MOBILE-004)

Live tracking stores nothing new. It reads the courier's latest position (`courier_locations`, already kept) and sends a rounded copy to the order's customer, only while the delivery is on the way. The position is not written to the outbox, notifications, audit entries, logs, traces or Redis, and responses are marked `no-store`. The customer app keeps it in memory only and stores no map tiles on disk.
