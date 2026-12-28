# Realtime events (Socket.IO)

> **Status:** [Implemented] in session 24 (T-RT-001, T-RT-002). Design and reasons: [ADR-0014](adr/0014-realtime.md). Source: plan §12.
> Realtime is a notification channel only. All state lives in PostgreSQL and is readable over REST (plan §12.1). A missed or repeated event is harmless: clients refetch.

## Connection and authentication

The gateway runs in the API process at path **`/api/v1/socket`** on the API origin, WebSocket transport.

| Client | Handshake | Notes |
|---|---|---|
| Mobile | `io(origin, { path: '/api/v1/socket', auth: { token: <access token> } })` | The token never goes in the query string (it gets logged). `LiveConnection` (mobile-core) asks the session for a valid token on every connect and reconnect |
| Web | `io(origin, { path: '/api/v1/socket', auth: { ticket } })` | The BFF gets the ticket from `POST /api/v1/realtime/tickets` (server function `getRealtimeTicket`). Single use, 30 s TTL (TR-A20). Every reconnect fetches a new ticket |

- **Checks at connect** (Socket.IO middleware, before the connection is accepted): the token or ticket, the session's status, the user's status, MFA (must be satisfied) and that the account still has a role the session's application serves. The session rules are the HTTP guard's (`PrincipalResolver`).
- **Origin:** a handshake that carries an `Origin` header outside `CORS_ORIGINS` is refused (browsers always send one on a WebSocket; the mobile apps send none).
- **Refusal:** the client gets `connect_error` whose `data.code` is `UNAUTHENTICATED`, `TOO_MANY_CONNECTIONS` or `UNAVAILABLE`.
- **Ready signal:** after joining its rooms the server emits `ready` to the socket. Clients treat `ready`, not `connect`, as "live".
- **Session changes:**
  - `identity.sessions_revoked` disconnects that session's sockets;
  - `identity.user_suspended` disconnects all of the user's sockets (TR-A03);
  - `merchant.member_removed` `{userId, storeIds}` makes the member's sockets leave that merchant's store rooms (they stay connected);
  - every socket is also re-checked every 5 minutes (`SESSION_RECHECK_MS`, T-SEC-001): it is dropped if its session or account is no longer valid or its role for the application was revoked, and its store rooms follow the current memberships (removed member, narrower branch scope, rejected merchant). This is the bound for whatever no event announces. Revoking a role ends that application's sessions (T-SEC-004), so it arrives as `identity.sessions_revoked`.
- **Limits:**
  - at most 5 concurrent sockets per user across all API instances;
  - `maxHttpBufferSize` 16 KB;
  - the server handles no client-to-server events.

### `POST /api/v1/realtime/tickets`

Authenticated, any session. Response `{ ticket, expiresIn: 30, path: '/api/v1/socket' }`. The ticket is 32 random bytes (base64url). Redis keeps only its SHA-256 hash (`rt:ticket:<hash>`) and the session it stands for, and `GETDEL` makes it single use.

## Rooms (server-assigned; clients never choose room names)

| Room | Joined when | Who |
|---|---|---|
| `user:{userId}` | At connect | Every socket of the account |
| `session:{sessionId}` | At connect | Every socket of one session (used to disconnect a revoked session) |
| `store:{storeId}` | At connect, merchant portal sessions only | Each branch of the user's active memberships; all branches of the merchant for an all-branches member |

**No client-joined rooms.** The courier position (T-MOBILE-004) goes to the customer's `user:` room, decided by the server for each report; the `delivery:{id}` room once planned here is not built and not needed. **Not built yet:** `admin:operations` (the admin operations board).

## Server-to-client events

Payloads are minimal and contain no personal data. Clients refetch over REST for details.

| Event | Rooms | Payload | Produced from outbox event |
|---|---|---|---|
| `order.created` | `store:{storeId}` | `{ orderId, storeId, occurredAt }` | `order.placed` |
| `order.status_changed` | `store:{storeId}`, `user:{customerId}` | `{ orderId, status, version, reasonCode, occurredAt }` | `order.placed` (customer only, status `PLACED`) and every `order.<status>` (`accepted`, `rejected`, `cancelled`, `expired`, `preparing`, `ready`, …) |
| `delivery.offer_created` | `user:{courierId}` | `{ offerId, deliveryId, expiresAt, occurredAt }` | `delivery.offered` |
| `delivery.assigned` | `user:{courierId}` | `{ deliveryId, occurredAt }` | `delivery.assigned` |
| `notification.created` | `user:{userId}` | `{ notificationId, app, type, occurredAt }` | `notification.created` (written with the notification record, ADR-0015). Each app keeps only its own `app` and refetches `GET /me/notifications` |
| `delivery.status_changed` | `store:{storeId}`, `user:{customerId}`, `user:{courierId}` | `{ deliveryId, orderId, status, occurredAt }` | `delivery.assigned` (store and customer, status `ASSIGNED`), `delivery.at_store`, `picked_up`, `en_route`, `delivered`, `failed`, `searching` |
| `delivery.messages_changed` | `user:{customerId}`, `user:{courierId}` | `{ deliveryId, orderId, occurredAt }` | `delivery.message_sent` (T-DELIVERY-015). Never the text, never the store. The app reads the conversation again |

### `delivery.location_updated` (T-MOBILE-004)

| Event | Room | Payload | Produced by |
|---|---|---|---|
| `delivery.location_updated` | `user:{customerId}` | `{ orderId, lat, lng, recordedAt }` | The API, after the courier's accepted location report commits (not the outbox) |

- **When:** only when [`GET /orders/:orderId/tracking`](api-contracts.md) would show a position (one shared rule, policy `delivery.tracking`), at most once per `minIntervalSeconds` and delivery (Redis key `tracking:sent:{deliveryId}`, which holds no position).
- **Volatile and best effort:** nothing is queued, retried or stored. A Redis or socket failure never fails the courier's report; the client keeps its REST view.
- **Known limits (accepted):** the room is the whole account, so the customer's other signed-in applications (courier, merchant or staff) also receive the event for their own order, although REST refuses those sessions. A delivery that ends between the server's check and the publish can still produce one last event; the app clears the position on the status event.
- **Privacy:** the coordinates are rounded by the server.

A custody transfer after pickup (`delivery.custody_transferred`) sends `delivery.assigned` to the new courier and `delivery.status_changed` (unchanged status) to the store, the customer and both couriers.

- **Cancellations.** A cancellation is an `order.status_changed` with `status: 'CANCELLED'` and its `reasonCode`. There is no separate `order.cancelled` socket event.
- **Producer.** The worker's `RealtimeFanout` handles each outbox event once (BullMQ, at least once). It looks up the order's store and customer through ordering's public `OrderParties`. Then it emits through the Socket.IO Redis emitter, and the API's Redis adapter delivers to the sockets (plan §12.5).
- **Channels.** Redis pub/sub ignores the database number, so the channel names start with `REALTIME_CHANNEL_PREFIX` (default `socket.io`), the same for the API and the worker. Installations or test runs that share one Redis server use different prefixes; the test set-ups derive one per test database.
- **Ordering.** `order.status_changed` carries the order `version`. Clients refetch anyway, so they need no ordering logic.

## Reconnection contract

- **On every (re)connect,** the client refetches the current state from REST:
  - merchant: `GET /merchant/orders`;
  - customer: `GET /orders/{orderId}` for an open order, and `GET /orders`;
  - courier: `GET /courier/offers/current` and `GET /courier/deliveries/current`.
- **No server replay.** The server does not replay missed events.
- **Polling stays as the safety net:**
  - merchant board: 10 s while live, 5 s otherwise;
  - courier app: 15 s while live, 5 s otherwise.
- **Read receipts.** Receiving a socket event does not mean the user has read it (plan §12.4).
