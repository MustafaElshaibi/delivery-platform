# API contracts

> The **authoritative machine-readable contract** is [`packages/api-spec/openapi.json`](../packages/api-spec/openapi.json), generated from the code with `pnpm openapi:export` and checked for drift in CI. This document indexes endpoints, marking each as **[Implemented]** or **[Planned]**. Planned shapes may change until the related decisions are approved. Conventions are in [ADR-0004](adr/0004-api-conventions.md).

## Conventions (summary) [Implemented]

- **Base path:** `/api/v1`. JSON only, with a 100 kB request limit.
- **Envelopes:**
  - Success: `{ success: true, data, meta: { requestId } }`
  - Error: `{ success: false, error: { code, message, details[] }, meta: { requestId } }`
- **Request IDs:** `x-request-id` is accepted when it is a UUID and is always echoed back.
- **Auth** [Planned, D-002]: `Authorization: Bearer <access token>` for mobile. Web goes through the TanStack Start BFF using HttpOnly cookies.
- **Idempotency:** the `Idempotency-Key` header, 8–128 characters, required where marked **(I)**.
- **Pagination** [Planned]: `?limit=&cursor=`, returning `meta.nextCursor`.
- **Money** [Pending D-003]: `{ amountMinor: string, currency: string }`.
- **Coordinates:** `{ lat: number, lng: number }`.

## Platform error codes [Implemented]

| HTTP | `code` | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | DTO validation failed; `details[]` holds `{ field, issue }` |
| 400 | `MALFORMED_JSON` | Body is not valid JSON |
| 400 | `BAD_REQUEST` | Other malformed request |
| 401 | `UNAUTHENTICATED` | Missing, invalid or expired credentials |
| 403 | `FORBIDDEN` | Authenticated but not allowed |
| 404 | `NOT_FOUND` | Unknown route, or a resource that does not exist **or is not visible to the caller** (avoids revealing that IDs exist) |
| 409 | `CONFLICT` / module codes | State conflict |
| 409 | `IDEMPOTENCY_IN_PROGRESS` | Same key is still processing |
| 413 | `PAYLOAD_TOO_LARGE` | Body over the limit |
| 422 | `IDEMPOTENCY_KEY_REUSED` | Same key sent with a different body |
| 422 | module codes | Business rule violated |
| 429 | `RATE_LIMITED` | Rate limit hit [Planned T-FOUND-019] |
| 500 | `INTERNAL_ERROR` | Unexpected error; no details exposed |
| 503 | `SERVICE_UNAVAILABLE` | A dependency is down (readiness) |

Planned module codes:

- **Ordering:** `ORDER_STATE_CONFLICT`, `QUOTE_CHANGED`, `QUOTE_EXPIRED`, `STORE_CLOSED`, `OUTSIDE_SERVICE_AREA`, `INSUFFICIENT_STOCK`, `MINIMUM_ORDER_NOT_MET`, `CART_STORE_MISMATCH`
- **Delivery:** `OFFER_NOT_AVAILABLE`, `DELIVERY_ALREADY_ASSIGNED`, `DELIVERY_STATE_CONFLICT`, `COURIER_NOT_ELIGIBLE`
- **Payments:** `PAYMENT_STATE_CONFLICT`, `REFUND_EXCEEDS_PAYMENT`
- **Identity:** `INVALID_CREDENTIALS`, `ACCOUNT_SUSPENDED`, `OTP_INVALID`, `OTP_EXPIRED`, `SESSION_REVOKED`

## Endpoint index

Legend: **Auth** column values are `public`, `C` (customer), `M` (merchant member with a permission), `K` (courier), `A` (platform admin role), `S` (support), and `sig` (provider signature).

### Platform

| Method | Path | Auth | Status |
|---|---|---|---|
| GET | `/health/live` | public | **[Implemented]** |
| GET | `/health/ready` | public; restrict at the proxy in production | **[Implemented]** |

### Identity (pending D-002; TR-A04 additions marked ➕)

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/auth/register` ➕ | public | Phone + password; rate limited |
| POST | `/auth/otp/request` ➕, `/auth/otp/verify` ➕ | public | D-002b; generic responses |
| POST | `/auth/login` | public | Generic `INVALID_CREDENTIALS` |
| POST | `/auth/refresh` | refresh token | Rotation with reuse detection |
| POST | `/auth/logout` | any | Revokes the current session |
| POST | `/auth/password/reset-request` ➕, `/auth/password/reset` ➕ | public | |
| GET / PATCH | `/me` | any | |
| GET | `/me/sessions`; DELETE `/me/sessions/:sessionId` | any | Own sessions only |
| GET / POST / PATCH / DELETE | `/me/addresses[/:id]` ➕ | C | Soft delete |
| POST | `/me/devices` ➕ | any | Push token registration |
| POST | `/realtime/ticket` ➕ | web session | Single-use socket ticket (TR-A20) |

### Stores and catalog (public browse)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/stores?lat&lng&type&q&cursor` | public | Only active stores whose service area contains the point; includes `isOpenNow` |
| GET | `/stores/:storeId` | public | |
| GET | `/stores/:storeId/products?categoryId&q` | public | Only available products |
| GET | `/products/:productId` | public | Includes option groups |
| GET | `/categories?storeId` | public | |

### Cart, checkout and orders (customer)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/cart` | C | |
| POST | `/cart/items` | C | Rejects items from another store (`CART_STORE_MISMATCH`) unless `replaceCart=true` |
| PATCH / DELETE | `/cart/items/:itemId` | C | |
| POST | `/checkout/quote` | C | Server-computed; returns `quoteId` and `expiresAt` |
| POST | `/orders` **(I)** | C | Body `{ quoteId, addressId, paymentMethod, notes, missingItemsPolicy }`; never accepts totals |
| GET | `/orders`, `/orders/:orderId` | C (own) | Other customers' orders return 404 |
| POST | `/orders/:orderId/cancel` **(I)** | C (own) | Allowed per the cancellation matrix |
| GET | `/orders/:orderId/status-history` | C (own) | |
| GET | `/orders/:orderId/tracking` ➕ | C (own) | Delivery state; courier location only while active |
| POST | `/orders/:orderId/review` ➕ | C (own) | After `DELIVERED` only |
| POST | `/support/tickets` ➕ | C / M / K | |

### Merchant

All merchant routes are scoped by membership: `?storeId=` is required wherever the member has access to more than one store.

| Method | Path | Notes |
|---|---|---|
| GET | `/merchant/orders?storeId&status` | |
| POST | `/merchant/orders/:id/accept` **(I)**, `/reject` **(I)**, `/start-preparing` **(I)**, `/ready` **(I)** | 409 on an invalid state |
| POST | `/merchant/orders/:id/unavailable-items` ➕ **(I)** | D-015 |
| CRUD | `/merchant/products`, `/merchant/categories` ➕, `/merchant/option-groups` ➕ | |
| PATCH | `/merchant/inventory/:inventoryItemId` | Body `{ delta or setTo, reason }`; creates a movement |
| GET / PATCH | `/merchant/stores/:id` ➕, `/merchant/stores/:id/hours` ➕, `/merchant/stores/:id/status` ➕ (pause or busy) | |
| CRUD | `/merchant/members` ➕ | Owner only |
| GET | `/merchant/settlements` | Finance permission |
| POST | `/merchant/uploads` ➕ | Presigned URL |

### Courier

| Method | Path | Notes |
|---|---|---|
| POST | `/courier/availability` | `{ available, location }` |
| GET | `/courier/offers` | Pending, unexpired offers addressed to the caller |
| POST | `/courier/offers/:offerId/accept` **(I)**, `/reject` ➕ **(I)** | Atomic |
| GET | `/courier/deliveries/active` ➕ | Resync after reconnect |
| POST | `/courier/deliveries/:id/arrived` **(I)**, `/pickup` **(I)**, `/en-route` ➕ **(I)**, `/delivered` **(I)**, `/failed` **(I)** | Body includes `expectedStatus` |
| POST | `/courier/deliveries/:id/cash-collected` ➕ **(I)** | `{ amountMinor }` (D-012) |
| POST | `/courier/location` | Rate limited, about 1 every 5 s |
| GET | `/courier/history`, `/courier/earnings` ➕ | |

### Payments

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/orders/:orderId/payment-intents` **(I)** | C (own) | D-018 |
| GET | `/payments/:paymentId` | C (own) / A | |
| POST | `/payments/:paymentId/refunds` **(I)** | A (finance) | Audited |
| POST | `/payments/webhooks/:provider` | sig | `@RawResponse`; deduplicated by provider event ID |

### Admin ➕ (role and permission scoped; every mutation is audited)

- **Directory:** `/admin/merchants`, `/admin/stores`, `/admin/couriers` (including approve and suspend), `/admin/customers`, `/admin/users/:id/roles`, `/admin/users/:id/suspend`
- **Configuration:** `/admin/cities`, `/admin/service-areas`, `/admin/pricing-rules`, `/admin/commission-rules`
- **Operations:** `/admin/orders` (search, detail, status override with reason), `/admin/dispatch/queue`, `/admin/deliveries/:id/assign`
- **Finance:** `/admin/payments`, `/admin/refunds`, `/admin/cash-collections` (reconciliation), `/admin/settlements` (create, approve, mark paid)
- **Audit and support:** `/admin/audit-logs` (read-only), `/admin/support/tickets`, `/admin/jobs/failed` (DLQ review and retry)
