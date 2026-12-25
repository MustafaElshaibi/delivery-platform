# ADR-0015: In-app notification records

- **Status:** Accepted (reversible)
- **Date:** 2026-11-27
- **Related:** plan §17; T-NOTIFY-001 (T-NOTIFY-002/003 build on it); DC-002; ADR-0005, ADR-0014; docs/integrations.md

## Context

Live updates (ADR-0014) reach only an open app, and they say only "something changed". Customers need a list of what happened to their orders. Push for closed apps (T-NOTIFY-003) needs a record to send from: plan §17.3 says to persist important notifications before any external send. One account can be both customer and courier, and sessions belong to one application (DC-002).

## Decision

- **Module:** a `notifications` module owns `notifications`, as `architecture.md` planned. The API side is read-only for clients; the worker writes.
- **Writing:** transactional outbox handlers (`NotificationRecorder`), one per source event.
  - The rows and the `processed_messages` marker commit together, so a redelivered event never notifies twice. A unique key `(source_message_id, user_id, app, type)` is a second guard.
  - Each new row appends `notification.created` to the outbox in the same transaction. Realtime turns it into a socket event to `user:{id}`. Push will hang off the same event, after the record exists.
- **Content:** a `type` plus minimal ids and codes in `data` (for example `orderId`, `reasonCode`). There is no text, address, phone or amount. Clients render the text in the user's language and ignore types they do not know. The database checks the type format and keeps `data` an object under 2 KB. Versioned templates for push and SMS text are T-NOTIFY-002.
- **Application scoping:** every row names the application it belongs to (`CUSTOMER_APP`, `COURIER_APP`, …). A session reads only its own application's rows. A row of another application or another account is 404.
- **Immutability:** a trigger allows only `read_at` to change, and only once. Retention will delete old rows in a worker job; the runtime role cannot truncate.
- **API (any signed-in session, like `/me`):**
  - `GET /me/notifications`: newest first, keyset pages on `(created_at, id)` with an opaque `before` cursor, and the unread count;
  - `GET /me/notifications/unread-count`;
  - `POST /me/notifications/:id/read`, idempotent;
  - `POST /me/notifications/read-all`.
- **Who is notified.** This is a product choice, kept in one pure function (`notifications/domain/notification-policy.ts`) so the owner can change it cheaply. It is not an approved business rule.

  | Outbox event | Recipient (app) | Type |
  |---|---|---|
  | `order.accepted` | customer (customer app) | `ORDER_ACCEPTED` |
  | `order.rejected` | customer | `ORDER_REJECTED` (+ `reasonCode`) |
  | `order.expired` | customer | `ORDER_EXPIRED` |
  | `order.cancelled`, except the customer's own cancellation | customer | `ORDER_CANCELLED` (+ `reasonCode`) |
  | `delivery.picked_up` | customer | `ORDER_ON_THE_WAY` |
  | `order.completed` | customer | `ORDER_DELIVERED` |
  | `order.fulfillment_failed` | customer | `ORDER_NOT_DELIVERED` |
  | `delivery.assigned` by Operations (`manual`) | courier (courier app) | `DELIVERY_ASSIGNED` |
  | `delivery.handover_confirmed` (support confirmed a PIN handover, ADR-0018; session 25) | courier (courier app) | `DELIVERY_HANDOVER_CONFIRMED` |
  | `payment.cash_handed_in` (Finance recorded a hand-in, T-SETTLEMENT-009) | that courier (courier app) | `CASH_HAND_IN_TO_CONFIRM` (`handoverId`; no amount on the lock screen) |

  | `courier.decided` (Operations approves, rejects, suspends or reinstates; T-GAPS-55) | the applicant (customer app, where the application screen is) | `COURIER_APPLICATION_APPROVED`, `COURIER_APPLICATION_REJECTED`, `COURIER_SUSPENDED`, `COURIER_REINSTATED` (no data: the staff's reason is internal) |

  The table above is the first version's; support replies were added later (ADR-0040).

  The built-in push text of the four courier types is neutral ("An update on your courier application/account. Open the app to see it."): a locked screen never names the decision. The list inside the app does. The `type` in the push data map routes the tap and is never displayed.

  Merchants are not notified here. Their live board and chime cover new orders (ADR-0014), and store-wide notifications need a different audience (branch members).

## Consequences

- **Lag:** a notification appears after the worker has handled the event, usually within a second. If Redis or the worker is down, the record waits in the outbox, and nothing is lost.
- **Not built:**
  - merchant and admin notifications, including the 3-minute acceptance reminder (`background-jobs.md`);
  - user preferences, which matter for marketing messages only;
  - retention;
  - push (T-NOTIFY-003) and templates (T-NOTIFY-002).
- **Changing the policy:** a new type is a code change in one function plus client text. Clients that do not know a type skip it.
