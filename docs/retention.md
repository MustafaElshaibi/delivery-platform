# Data retention

> Decision: D-023 (an **initial technical policy**, legal confirmation pending). Design: [ADR-0029](adr/0029-data-retention.md). Task: T-OPS-006.

## What is purged

| Category | Table (owner) | Default (range) | Age measured by | Scopes of `retention.<category>` | What a run does |
|---|---|---|---|---|---|
| `courier_location_pings` | `courier_location_pings` (delivery) | 30 days (7–3650) | `received_at` (server clock) | platform, country, market | Deletes the ping |
| `payment_webhook_payloads` | `payment_webhook_events.payload` (payments) | 90 days (7–3650) | `received_at` | platform (events carry no market of their own) | Sets the payload of a finished event to NULL; the event row, its sha256 and outcome are kept. Events of an unresolved reconciliation case (about the event, or its payment) are kept |
| `notification_payloads` | `notifications` (notifications) | 90 days (7–3650) | `created_at` | platform | Sets `data` to `{}` and `erased_at`. Type, recipient, app, times, read state and push results are kept. Erased rows are not listed or counted by `/me/notifications`, and never pushed. Titles and bodies are not stored (they are rendered from `data` when read) |
| `message_addresses` | `verification_challenges` (identity) | 90 days (7–3650) | `created_at` | platform | Empties `target` (phone or email) and `code_hash`; purpose, channel, times and send result are kept. `push_deliveries` and `message_delivery_attempts` hold no address or content |
| `courier_latest_positions` | `courier_locations` (delivery) | 1 day (1–30) | `received_at` | platform, country, market | Deletes the position of a courier who is OFFLINE, has no ACTIVE assignment and no delivery under way. The next report stores a new one |
| `delivery_messages` | `delivery_messages` (delivery) | 90 days (7–3650) | `created_at` | platform | Sets `body` to NULL and `erased_at`; who wrote and when are kept. A hold on the customer or on the courier keeps the text |
| `audit_logs` | `audit_logs` (platform/audit) | 730 days (365–3650) | `occurred_at` | platform | Deletes account security events and profile views only (below) |

### Audit rows

Audit rows stay append-only. The runtime role has only SELECT and INSERT; the one way to delete is `purge_audit_log_batch(cutoff, limit)` (SECURITY DEFINER). The rules are inside that function, so calling it directly removes no more than the job may:

- **Only these actions:** `auth.login_succeeded`, `auth.login_failed`, `auth.account_locked`, `auth.mfa_enabled`, `auth.mfa_verified`, `auth.mfa_recovery_code_used`, `auth.mfa_failed`, `auth.password_changed`, `auth.password_reset`, `auth.sessions_revoked`, `auth.refresh_token_reuse_detected`, `identity.{verify_phone,verify_email,password_reset,change_phone,change_email}_confirmed`, `user.registered`, `admin.user_viewed`, `customer.profile_viewed`, `courier.profile_viewed`. **Every other row is kept indefinitely**: money, settlement, ledger, order, delivery, merchant, role, configuration, retention, support and review records, `auth.step_up`, file and order views, and any action added later. Widening the list needs a migration.
- **Never under 365 days**, whatever the policy says, and at most 10,000 rows a call.
- **Legal holds:** a platform hold, any country or market hold on the category (an audit row belongs to neither), or an account hold on the actor or on the account the row is about.
- **Open cases** about those accounts: a support ticket that is not CLOSED, an open delivery incident, an unresolved cash discrepancy, payment reconciliation case or payout case, or a proposed refund request.

The API and the worker share one database role, so the database cannot tell the retention job from other application code: what it guarantees is the rules above, not the caller. The production switch is enforced by the application, as for every category. A separate database login for the job would be a deployment change for the owner to decide.

Financial, order and delivery records have no purge.

**Incident evidence** (`delivery_incident_evidence` and its `INCIDENT_EVIDENCE` files, T-DELIVERY-014) belongs to the delivery records: no retention category, no period decided (D-023) and no purge, superseded files included. Photos may show people or homes; a period needs an owner decision.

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

## Holds and rows with no market

Notifications, verification challenges and audit rows belong to an account but to no market. An account hold keeps that account's rows; a **country or market hold keeps every row** of the categories it covers (`retention_hold_active_unplaced`), since nothing shows a row is outside it. Release such a hold, or give it one category, so the others are purged.

A webhook payload matched to a payment attempt or refund follows holds on its order's market, that country and the customer (`retention_hold_active_for_order`; an unknown order keeps the row). One matched to neither is kept by a platform hold and by any country or market hold.

A market can have no country (rows older than the requirement). Any country hold on the category keeps its rows, in every category.

## Metrics

`retention.runs` (category, mode, status) and `retention.rows_purged` (category): counts only.

## Not done

Anonymisation of deleted accounts, and, if the owner requires it, a second-person approval for releasing holds or enabling production purges (open question under D-023 in [open-decisions](open-decisions.md)). Audit rows outside the list above have no purge. Also kept, with no approved period: merchant invitation emails, device tokens (revoked ones included).

- **Courier nomination phone numbers** (`merchant_courier_nominations.phone`, T-DELIVERY-011) are kept, including for declined, revoked and expired nominations of people without an account. No period is approved, so nothing purges them. Merchants see them masked until the person accepts; audit and outbox rows never carry them.

## Courier position shown to customers (T-MOBILE-004)

Live tracking stores nothing new. It reads the courier's latest position (`courier_locations`, already kept) and sends a rounded copy to the order's customer, only while the delivery is on the way. The position is not written to the outbox, notifications, audit entries, logs, traces or Redis, and responses are marked `no-store`. The customer app keeps it in memory only and stores no map tiles on disk.
