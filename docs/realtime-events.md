# Realtime events (Socket.IO)

> **Status:** [Planned]. Target tasks are T-RT-001 and T-RT-002 in Phase 5. Source: plan §12.
> Realtime is a notification channel only. All state lives in PostgreSQL and is readable over REST (plan §12.1).
>
> **Source events available now (session 12):** the outbox already carries `order.placed`, `order.accepted`, `order.rejected`, `order.cancelled`, `order.expired`, `order.preparing` and `order.ready` (see `background-jobs.md`). The Socket.IO gateway (T-RT-001) will map them to the server-to-client events below.

## Connection and authentication

| Client | Handshake | Notes |
|---|---|---|
| Mobile | `io(url, { auth: { token: <access token> } })` | Never put the token in the query string (it gets logged) |
| Web | `io(url, { auth: { ticket } })`, where the ticket comes from the BFF via `POST /realtime/ticket` | Single use, 30 s TTL (TR-A20) |

- The gateway validates the token or ticket and the session's status. It rejects the connection with `UNAUTHENTICATED` when either is invalid.
- On `session.revoked` or `user.suspended`, the server disconnects all of that user's sockets (TR-A03).
- When an access token expires mid-connection, the client refreshes it over REST and reconnects. The server re-checks the session every 5 minutes.
- **Limits:** at most 5 concurrent connections per user, and at most 20 client messages per 10 seconds (plan §12.4).

## Rooms (server-assigned; clients never choose room names)

| Room | Joined when | Authorization |
|---|---|---|
| `user:{userId}` | At connect | The authenticated principal |
| `store:{storeId}` | At connect, for each store the user is a member of | Membership checked at connect and re-checked on membership change |
| `delivery:{deliveryId}` | Client emits `delivery.subscribe {deliveryId}` | The order's customer, or the assigned courier, while the delivery is active |
| `admin:operations` | At connect | Server-side role check only (plan §12.3) |

## Server-to-client events

Payloads are minimal and contain no personal data. Clients refetch over REST for details.

| Event | Rooms | Payload |
|---|---|---|
| `order.created` | `store:{id}` | `{ orderId, storeId, createdAt }` |
| `order.status_changed` | `user:{customerId}`, `store:{id}` | `{ orderId, status, version, occurredAt }` |
| `order.cancelled` | `user:*`, `store:*` | `{ orderId, reasonCode, occurredAt }` |
| `delivery.offer_created` | `user:{courierId}` | `{ offerId, deliveryId, expiresAt, storeArea, dropoffArea, fee }` |
| `delivery.assigned` | `user:{customerId}`, `store:{id}` | `{ deliveryId, orderId }` |
| `delivery.status_changed` | `user:{customerId}`, `store:{id}`, `delivery:{id}` | `{ deliveryId, status, version }` |
| `delivery.location_updated` | `delivery:{id}` | `{ deliveryId, lat, lng, recordedAt }`, throttled to 1 every 5 s |
| `notification.created` | `user:{id}` | `{ notificationId }` |

- **Producer.** Events are produced by outbox consumers in the worker. Emission from the worker goes through the Socket.IO Redis emitter, or through the adapter once there are several instances (plan §12.5).
- **Ordering.** Clients use `version` to discard stale updates.

## Reconnection contract

- **On reconnect,** the client refetches the current state from REST. That means `GET /orders/:id`, `GET /courier/deliveries/active` and `GET /merchant/orders?status=…`.
- **No server replay.** The server does not replay missed events.
- **Read receipts.** Receiving a socket event does not mean the user has read it (plan §12.4).
