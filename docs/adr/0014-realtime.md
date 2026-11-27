# ADR-0014: Realtime with Socket.IO, the outbox and Redis

- **Status:** Accepted (reversible)
- **Date:** 2026-11-27
- **Related:** plan §12, §19.4; T-RT-001, T-RT-002; ADR-0005, ADR-0006, ADR-0008; TR-A03, TR-A20; docs/realtime-events.md

## Context

The order board, the courier app and the customer app polled every 5 seconds. In the session-22 phone test an offer expired because the courier app was not looking. Plan §12 names Socket.IO, server-assigned rooms and a REST resync on reconnect, and §12.5 the Redis adapter for several instances. Business events already leave the database through the transactional outbox and reach the worker over BullMQ (ADR-0005, ADR-0008).

## Decision

### Where events come from

The worker turns outbox events into socket events. A `RealtimeFanout` registers one *external* handler per event type, and the routing itself is a pure function (`modules/realtime/domain/routing.ts`).

- It publishes through the Socket.IO **Redis emitter**. Every API instance runs the **Redis adapter** and delivers to its own sockets.
- Even with one API instance the adapter is needed: it is the path from the worker into the API.
- Delivery is at least once. A duplicate socket event is harmless, because clients refetch over REST and orders carry their version.
- No use case emits directly, and no socket event changes state. Realtime is a notification channel only (plan §12.1).

### The gateway

- **Address:** a Nest `@WebSocketGateway` on the API, through `RedisIoAdapter` (`platform/realtime`), at path **`/api/v1/socket`**. It is under the API prefix, so the reverse proxy needs no new rule. It is deliberately not under a REST route: Socket.IO answers every HTTP request below its path, which first swallowed `/api/v1/realtime/tickets`.
- **Authentication** happens in Socket.IO middleware, before the connection is accepted:
  - mobile apps send `auth.token`, the current access token;
  - web apps send `auth.ticket`.

  Both go through `PrincipalResolver` (identity), which applies the same rules as the HTTP guard. MFA must be satisfied. A refused client gets `connect_error` with `UNAUTHENTICATED`, `TOO_MANY_CONNECTIONS` or `UNAVAILABLE`.
- **Web tickets** (TR-A20): the browser never holds the session, which the BFF keeps server-side.
  - The BFF calls `POST /api/v1/realtime/tickets` and passes only the ticket to the browser.
  - A ticket is 32 random bytes, stored in Redis as a SHA-256 hash for 30 s, and redeemed with `GETDEL`, so it works once.
  - A reconnect asks for a new ticket.
- **Rooms:** the server assigns them, and clients never choose.

  | Room | Who is in it |
  |---|---|
  | `user:{id}` | every socket of the account |
  | `session:{id}` | every socket of one session, so a revoked session can be disconnected |
  | `store:{id}` | merchant portal sessions only, one room per branch of the account's active memberships; all branches for an all-branches member |

- **Limits:**
  - at most 5 sockets per account, counted across instances through the adapter;
  - messages up to 16 KB;
  - clients send nothing the server acts on.
- **Session changes:** `identity.sessions_revoked` disconnects `session:{id}` and `identity.user_suspended` disconnects `user:{id}`, both through the emitter. Every socket is also re-checked every 5 minutes.

### Events (minimal, no personal data)

| Event | Rooms | Payload |
|---|---|---|
| `order.created` | store | `orderId, storeId, occurredAt` |
| `order.status_changed` | store, customer | `orderId, status, version, reasonCode, occurredAt` |
| `delivery.offer_created` | courier | `offerId, deliveryId, expiresAt, occurredAt` |
| `delivery.assigned` | courier | `deliveryId, occurredAt` |
| `delivery.status_changed` | store, customer, courier | `deliveryId, orderId, status, occurredAt` |

- **Customer lookup:** the order's customer comes from `OrderParties`, ordering's new public read-only query.
- **Producer change:** `delivery.assigned` now also carries `orderId`.

### Clients

- **Merchant portal:** `useLive` with a ticket from the `getRealtimeTicket` server function.
  - An event refetches the board.
  - A new order for the branch plays a two-tone chime (Web Audio, can be switched off).
  - Polling stays: every 10 s while live, 5 s otherwise. The e2e environment runs no worker, so tests rely on it.
- **Mobile:**
  - **Shared client:** `LiveConnection` in mobile-core (`socket_io_client` 3.1.6). Its auth callback asks the session for a fresh token on every connect, so it follows token refresh. One connection per signed-in session (a provider watching the session).
  - **Courier app:** an event refetches the offer and delivery at once. A (re)connect resyncs. While live, polling slows to 15 s, and it continues in the background while on duty (ADR-0013, T-MOBILE-007).
  - **Customer app:** the open order screen and the order list refetch on events for them, and on reconnect.

## Consequences

- **Lost events:** if Redis is down, events published meanwhile are lost. Clients notice nothing until their next poll or reconnect. That is acceptable because REST is the truth.
- **Ticket endpoint:** any signed-in session may ask for a ticket. It gives no more than that session's own rooms.
- **Not built:** `delivery:{id}` rooms (live courier position for the customer), `admin:operations`, `notification.created` and `order.cancelled` as a separate event (a cancellation is an `order.status_changed`). Push for closed apps is T-NOTIFY-003.
- **Naming:** the Dart client generated from the `realtime` tag has its own `RealtimeClient`, so the mobile-core class is named `LiveConnection`.
- **New dependencies:**
  - API: `@nestjs/websockets` and `@nestjs/platform-socket.io` 12.6.0, `socket.io` 4.8.4, `@socket.io/redis-adapter` 8.3.0, `@socket.io/redis-emitter` 5.1.0 (dev: `socket.io-client` 4.8.4);
  - merchant web: `socket.io-client` 4.8.4;
  - mobile: `socket_io_client` 3.1.6.
