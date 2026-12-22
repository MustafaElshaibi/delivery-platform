# ADR-0040: Support tickets and the audit log read API

- **Status:** Accepted (T-SUPPORT-001, T-WEB-009, 2026-12-21). Reversible engineering choices; the retention period of ticket data is open (D-023).
- **Builds on:** [ADR-0012](0012-business-policy-registry.md) (policies), [ADR-0015](0015-in-app-notifications.md) (notifications).

## Rule

A ticket **never** changes an order, payment, refund, delivery or role. The `support` module reads other modules through their public contracts and writes only its own three tables. Staff act on an order or an account on that screen, with that screen's permission (plan §5.1).

## Decisions

1. **A module of its own**, `modules/support`, owning `support_tickets`, `support_ticket_messages` and `support_ticket_events`.
2. **A ticket belongs to an account and an application** (DC-002). A customer-app ticket is not listed, read or answered from a courier-app session of the same person, and the idempotency scope includes the application.
3. **Who may link an order:** the customer's own; a merchant member's, when the order's branch is in their scope (`orders.handle`, also while the merchant is suspended); a courier's, when they were ever assigned to its delivery (an offer is not enough). Anyone else gets `404 ORDER_NOT_FOUND`, the answer for an unknown id. The ticket takes the order's market.
4. **Messages and history are append-only** (triggers for every role, plus REVOKE for the runtime role). A ticket is never deleted, its facts (requester, order, market, subject, category) never change, and a CLOSED ticket is frozen. Internal notes may still be added to a closed ticket (they touch no ticket row); replies may not.
5. **State machine** (`domain/ticket-state.ts`): OPEN → IN_PROGRESS, WAITING_REQUESTER, RESOLVED; IN_PROGRESS ↔ WAITING_REQUESTER, both → RESOLVED; RESOLVED → OPEN or CLOSED; CLOSED is final. A requester's reply moves WAITING_REQUESTER to IN_PROGRESS and reopens a RESOLVED ticket inside the window (`409 SUPPORT_TICKET_REOPEN_EXPIRED` after it). Staff reopening needs a reason; resolving needs a note.
6. **Policy `support.tickets`** (operations-managed; platform and market): `maxOpenPerRequester` 5 (1–50), `reopenWindowDays` 7 (1–90). The cap counts the account's unresolved tickets in every application, including ones staff opened for it, under a per-account advisory lock. Reopening is not capped.
7. **The worker closes** resolved tickets past the window, hourly, in batches claimed with `FOR UPDATE SKIP LOCKED`, so two workers close each once.
8. **Concurrency:** staff changes of status, assignee and priority lock the row and require the version the caller saw (`409 SUPPORT_TICKET_CHANGED`). An internal note does not bump the version, and `lastMessageAt` moves only on messages the requester can see.
9. **What the requester sees:** their messages and public replies, authored `YOU` or `SUPPORT`. No staff name or id, priority, assignee, internal note or resolution note.
10. **Notifications:** `support.ticket_replied` (a public staff message) and `support.ticket_status_changed` (to RESOLVED) are outbox events whose payload is `{ticketId, ticketNumber}`. The notification goes to the application the ticket came from; the lock-screen text is generic. Audit rows carry the ticket number and old/new values, never a subject, message or note.
11. **Staff create with `INTERNAL` first message by default.** A PUBLIC one needs a requester. An account can be named only for an application it may use, and only on an order that concerns it.

## Audit log read API

`GET /admin/audit-logs` is served by a small `modules/audit-log` module. The table and its writer stay in `platform/audit` (with a read-only `AuditLogReader`); the route lives in a module because it needs identity (the permission guard and actor names), and `platform/` must not depend on business modules. No route writes, edits or deletes. Without `from` it searches the 7 days before `to` (or now), unless `resourceId` or `requestId` narrows it; the response says where the window starts, and the cursor keeps it. Metadata under sensitive keys (the logging redaction list) is returned as `[REDACTED]`: a second line of defence, since writers must not store such values at all. Reading is not itself audited per page, and there is no export. The migration adds one index, on `request_id`; the other filters were served by the existing indexes in an `EXPLAIN` on 60 000 rows.

## Not in this slice

Ticket screens in the merchant portal and the Flutter apps (the apps also do not yet show the two new notification types in their in-app list), attachments, SLA timers and a rate limit on requester messages beyond the open-ticket cap.
