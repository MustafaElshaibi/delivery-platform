# API contracts

> The **authoritative machine-readable contract** is [`packages/api-spec/openapi.json`](../packages/api-spec/openapi.json), generated from the code with `pnpm openapi:export` and checked for drift in CI. This document indexes endpoints. Every route in `openapi.json` is implemented; a row marked **[Planned]** or **[Not built]** is not in the code. `pnpm openapi:lint` fails when a route of `openapi.json` is not listed here; write each route with its method and its full path after `/api/v1` (the accepted forms are described in [`check-docs-coverage.mjs`](../scripts/check-docs-coverage.mjs)). Conventions are in [ADR-0004](adr/0004-api-conventions.md).

## Conventions (summary) [Implemented]

- **Base path:** `/api/v1`. JSON only, with a 100 kB request limit (service-area boundaries 512 kB, the catalogue import 1 MB).
- **Envelopes:**
  - Success: `{ success: true, data, meta: { requestId } }`
  - Error: `{ success: false, error: { code, message, details[] }, meta: { requestId } }`
- **Request IDs:** `x-request-id` is accepted when it is a UUID and is always echoed back.
- **Auth** [Implemented, D-002]: `Authorization: Bearer <access token>` for mobile. Web goes through the TanStack Start BFF using HttpOnly cookies.
- **Idempotency:** the `Idempotency-Key` header, 8–128 characters, required where marked **(I)**.
- **Pagination** [Implemented]: it differs by route and the position is inside `data`, not `meta`: most lists take `cursor`/`limit` and return `nextCursor`; `/me/notifications` takes `before`; `/admin/failed-jobs` takes `limit`/`offset`; statement lines take `afterLine`. The [capped finance lists](#capped-finance-lists) keep an array in `data` and return `meta.nextCursor`. Some lists are capped instead (stated per row).
- **Money** [D-003a]: whole minor units as strings in fields named `…Minor`, with the currency code (and, on most views, its `exponent`/`currencyExponent`) beside them.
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
| 429 | `RATE_LIMITED` | Rate limit hit |
| 500 | `INTERNAL_ERROR` | Unexpected error; no details exposed |
| 503 | `SERVICE_UNAVAILABLE` | A dependency is down (readiness) |

**Per-account limits** (all 429 with a stable code; only the per-minute limit sends `Retry-After`): signed-in changes, `ACCOUNT_WRITES_PER_MINUTE` (`RATE_LIMITED`); new orders, `ORDER_HOURLY_LIMIT`; new support tickets and messages, `SUPPORT_HOURLY_LIMIT`; new uploads, `UPLOAD_HOURLY_LIMIT`. A retry with the same `Idempotency-Key` does not count as a new order.

Common module codes (each section below lists more):

- **Ordering:** `ORDER_STATE_CONFLICT`, `QUOTE_CHANGED` (an expired quote is `QUOTE_CHANGED` with reason `expired`), `STORE_CLOSED`, `OUTSIDE_SERVICE_AREA`, `INSUFFICIENT_STOCK`, `MINIMUM_ORDER_NOT_MET`, `CART_STORE_MISMATCH`
- **Delivery:** `OFFER_NOT_AVAILABLE`, `DELIVERY_ALREADY_ASSIGNED`, `DELIVERY_STATE_CONFLICT`, `COURIER_NOT_ELIGIBLE`
- **Payments:** `PAYMENT_STATE_CONFLICT`, `REFUND_LIMIT_EXCEEDED`
- **Identity:** `INVALID_CREDENTIALS`, `ACCOUNT_SUSPENDED`, `VERIFICATION_FAILED` (wrong or expired code), `INVALID_REFRESH_TOKEN`, `SESSION_EXPIRED`

Step-up (ADR-0027): `POST /auth/step-up` `{code|recoveryCode}` (accounts with MFA) or `{password}`; 422 `STEP_UP_FAILED`. Sensitive actions answer 403 `RECENT_AUTH_REQUIRED`, `details[{field:"method", issue:"totp"|"password"}]`.

**Production posting gate (D-055).** With `NODE_ENV=production`, a request whose posting needs accounting approval (order completion of an online order, statement approval, adjustments, manual courier additions, compensation, a refund after completion, discrepancy resolution, office loss or employee debt) answers `422 POSTING_RULE_NOT_APPROVED` with `details: [{ field: "postingRule", issue: "<rule key>" }]`, and changes nothing. It can be retried once the rule is approved. Online payment is not offered or accepted (`422 PAYMENT_METHOD_UNAVAILABLE`) while the completion rule it would need is unapproved. Market activation reports the `postingRules` and `onlinePaymentRules` readiness items. See settlement-lifecycle §8.3.

## Endpoint index

Legend: **Auth** column values are `public`, `C` (customer), `M` (merchant member with a permission), `K` (courier), `A` (platform admin role), `S` (support), and `sig` (provider signature).

### Platform

| Method | Path | Auth | Status |
|---|---|---|---|
| GET | `/health/live` | public | **[Implemented]** |
| GET | `/health/ready` | public; restrict at the proxy in production | **[Implemented]** |

### Identity **[Implemented]** (ADR-0006; the authoritative contract is openapi.json)

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/auth/register` | public, auth rate limit | Customer: phone + password, returns tokens and `phoneVerificationId`. 409 `IDENTIFIER_UNAVAILABLE`. |
| POST | `/auth/login` | public, auth rate limit | `{identifier, password, clientType, presentRefreshToken?}`. 401 `INVALID_CREDENTIALS` (generic), 403 `ACCOUNT_SUSPENDED` / `CLIENT_NOT_ALLOWED`. A current, unused refresh token of the same account and application ends its session (`REPLACED_BY_SIGN_IN`); any other value is ignored |
| POST | `/auth/refresh` | public | Rotation. Reuse gives 401 `INVALID_REFRESH_TOKEN` and revokes the session. 401 `SESSION_EXPIRED`. |
| POST | `/auth/logout` | bearer (MFA may be pending) | Revokes the current session |
| POST | `/auth/password-reset/request` | public, auth rate limit | Always 202 `{requestId}` (no enumeration) |
| POST | `/auth/password-reset/confirm` | public, auth rate limit | `{requestId, code, newPassword}`. 422 `VERIFICATION_FAILED`, 400 `WEAK_PASSWORD`. |
| POST | `/auth/mfa/verify` | bearer (MFA pending) | `{code}` or `{recoveryCode}`. 422 `MFA_CODE_INVALID`. |
| GET / PATCH | `/me` | bearer | Profile, including `permissions` (effective permissions computed by the server, for UI only), `mfaEnabled`, `mfaState` (of this session, computed now) and `mfaRequired` (platform staff and merchant owners). PATCH updates `displayName`. |
| GET | `/me/sessions` | bearer | Own active sessions |
| DELETE | `/me/sessions/:sessionId` | bearer | Own session only (another user's gives 404). Needs a recent proof of identity (403 `RECENT_AUTH_REQUIRED`, ASVS 7.5.2); sign-out uses `/auth/logout` and needs none |
| POST | `/me/password` | bearer | Current password required; signs out other sessions. A wrong current password (here, on phone or email change and on password step-up) is 401 `INVALID_CREDENTIALS` and counts toward the sign-in lockout; a locked account gets the same answer and keeps its sessions. Clients must not treat this 401 as a lost session |
| POST | `/me/phone/verification`, `/me/email/verification` | bearer | 202 `{challengeId}`. 429 `OTP_RESEND_TOO_SOON` / `OTP_LIMIT_REACHED`, 409 `ALREADY_VERIFIED`. |
| POST | `/me/phone/change`, `/me/email/change` | bearer, recent auth (D-061b) | `{value, currentPassword}`, then confirm the code. 403 `RECENT_AUTH_REQUIRED`. The former contact is told afterwards |
| POST | `/me/verifications/:challengeId/confirm` | bearer | `{code}` |
| POST | `/me/mfa/totp/enroll`, `/me/mfa/totp/activate` | bearer (enrolment may be required), recent auth (D-061b) | Activation returns the recovery codes once; `endOtherSessions: true` also ends every other session. Other sessions that stay must verify the new factor |
| POST | `/me/mfa/recovery-codes` | bearer, recent auth with the second factor | Replaces all recovery codes and returns them once. 409 `MFA_NOT_ENABLED` |
| DELETE | `/me/mfa/totp` | bearer, recent auth with the second factor | Turns the factor off and ends the other sessions. 422 `MFA_CANNOT_BE_DISABLED` for platform staff and merchant owners; 409 `MFA_NOT_ENABLED` |
| POST | `/admin/staff` | `roles.platform.manage` | Creates a staff account; the person sets a password through password reset |
| GET | `/admin/users/:userId` | `users.read` | Access is audited |
| POST | `/admin/users/:userId/suspend`, `/admin/users/:userId/activate` | `users.suspend` | Suspension revokes all sessions |
| POST | `/admin/users/:userId/sessions/revoke` | `users.suspend`, step-up | `{reason}` (audited). Ends every session without suspending; realtime sockets and push tokens of those sessions follow. Not your own account; platform staff need `roles.platform.manage` |
| POST | `/admin/users/:userId/mfa/reset` | `users.mfa_reset` (super admin), step-up | `{reason, identityCheck: IN_PERSON\|KNOWN_MANAGER\|ONBOARDING_DOCUMENTS}` (audited; D-061c). Removes the factor and recovery codes, ends every session, tells the person. Never your own account (403); 409 `MFA_NOT_ENABLED`. Do not write identity document numbers in the reason |
| POST / DELETE | `/admin/users/:userId/roles[/:role]` | depends on the role | Escalation rules in ADR-0006. DELETE also ends the sessions of every application the account may no longer use |
| GET / PATCH | `/coverage`, `/admin/geo/markets/:marketId` | | **[Implemented]** Markets have `languages` (`ar`, `en`) and `defaultLanguage`; coverage returns both and Operations (`geo.manage`) set them. 422 `DEFAULT_LANGUAGE_NOT_OFFERED`. |
| GET | `/address-rules/:country` | public | **[Implemented]** `[{name, required}]`: the typed fields that country's address form shows (ADR-0023). |
| GET | `/phone-countries` | public | **[Implemented]** `{code, dialCode, nameEn, nameAr}` for every country a number can be entered for. Register, login, password reset, phone change and address bodies take an optional `phoneCountry` (ISO alpha-2) for a national number; without it `DEFAULT_PHONE_REGION` applies. 400 `INVALID_PHONE`. |
| GET / POST | `/me/addresses` | `addresses.own` (customers) | **[Implemented]** List (default first) and create. Body: `{label, details, courierNotes?, contactName?, contactPhone?, location:{lat,lng}, makeDefault?}`. The first address becomes the default. 422 `ADDRESS_LIMIT_REACHED` (20), 400 `INVALID_LOCATION` (out of range or 0,0) / `INVALID_PHONE`. Optional `marketId` (create and PATCH) picks the market where several serve the pin: 409 `MARKET_AMBIGUOUS` (details list `<id> <name>`), 422 `MARKET_NOT_SERVING_LOCATION`. Responses carry `marketId` (null when unbound). Typed fields (create and PATCH): optional `countryCode, region, city, district, street, building, floor, unit, postalCode, landmark`; 422 `ADDRESS_FIELDS_REQUIRED` (details list the fields) and `ADDRESS_COUNTRY_MISMATCH` (ADR-0023). Coverage markets carry `countryCode`. |
| GET / PATCH / DELETE | `/me/addresses/:addressId` | `addresses.own` | **[Implemented]** PATCH: omitted fields are unchanged and `null` clears optional fields. DELETE is a soft delete. Another customer's address gives 404 `ADDRESS_NOT_FOUND`. |
| POST | `/me/addresses/:addressId/default` | `addresses.own` | **[Implemented]** Exactly one default per customer |
| POST | `/realtime/tickets` | any session | **[Implemented, session 24]** `{ticket, expiresIn: 30, path: "/api/v1/socket"}`: a single-use ticket for one Socket.IO connection of this session (web BFFs; mobile apps send their access token instead). See [realtime-events.md](realtime-events.md) |
| GET | `/me/notifications?before&limit` | any session | **[Implemented, session 24]** In-app notifications of this account **in this application** (DC-002), newest first: `{items: [{id, type, data, createdAt, readAt}], nextCursor, unreadCount}`. `limit` 1–50 (default 20); `before` is the previous page's `nextCursor` (400 `INVALID_CURSOR` if it is not one of yours). `type` is a code (clients render the text and skip unknown types; `ORDER_AWAITING_ANSWER` in the merchant web application carries `{orderId, storeId}`, T-ORDER-016); `data` holds ids and codes only. Notifications whose content retention erased (90 days) are not listed or counted ([retention](retention.md)). See ADR-0015 |
| GET | `/me/notifications/unread-count` | any session | **[Implemented]** `{count}` |
| POST | `/me/notifications/:notificationId/read` | any session | **[Implemented]** Idempotent (keeps the first read time). Another account's or another application's notification: 404 `NOTIFICATION_NOT_FOUND` |
| GET | `/me/device-tokens` | any session | **[Implemented, T-NOTIFY-003]** `{items: [{id, app, platform, locale, tokenHint, lastSeenAt}]}`: your active push devices in this application. The token is never returned in full (`tokenHint` is its last six characters). See ADR-0039 |
| POST | `/me/device-tokens` | any session | **[Implemented]** Body `{token (20–4096 chars), platform: ANDROID\|IOS\|WEB, locale?: ar\|en}`. Idempotent upsert by token: the same token again refreshes it; a token another account held moves to you. Returns the device. Ending the session (logout, password reset, admin revoke) revokes its tokens |
| PUT | `/me/device-tokens/:deviceTokenId` | any session | **[Implemented]** Body `{token}`: replaces the token of one of your devices (the provider rotated it), keeping the id. Another account's device or a revoked one: 404 `DEVICE_TOKEN_NOT_FOUND` |
| DELETE | `/me/device-tokens/:deviceTokenId` | any session | **[Implemented]** Stops push on that device; revoking again is a no-op. Another account's device: 404 `DEVICE_TOKEN_NOT_FOUND` |
| POST | `/me/notifications/read-all` | any session | **[Implemented]** `{updated}` |
| push | delivery offer | the offered courier's courier-app devices | **[Implemented, T-MOBILE-013]** Not an HTTP route: the FCM message sent for `delivery.offered`. Data `{type: "DELIVERY_OFFER", deliveryId, offerId, expiresAt (ISO 8601)}`; data-only on Android (time to live until `expiresAt`, collapse key `offer-<offerId>`), with a generic title and body on iOS. No in-app record ([ADR-0051](adr/0051-mobile-push.md)) |

### Store types **[Implemented]** (T-MERCHANT-007, D-068, [ADR-0046](adr/0046-store-types-as-data.md))

Admin (`store_types.manage`: Operations, super admins; audited):

| Method | Path | Notes |
|---|---|---|
| GET | `/admin/store-types` | Every type with its flags, `version`, `branchCount` and every market's switch and branch count |
| POST | `/admin/store-types` | `{code, name, nameAr, icon, defaultInventoryMode, sortOrder?, status?, asksMissingItems?, hidesAddress?, regulated?, requiredDocuments?}`; 409 `STORE_TYPE_CODE_TAKEN` |
| PATCH | `/admin/store-types/:storeTypeId` | `{expectedVersion, ...fields, reason?}` (never `code`); 409 `STORE_TYPE_VERSION_CONFLICT`. Deactivating a type with branches needs `reason`. Turning `hidesAddress` off when it has branches needs step-up and `reason`. Ending `regulated` or dropping a required document of a regulated type needs `markets.activate` (403 `ACTIVATION_NOT_PERMITTED`), step-up (403 `RECENT_AUTH_REQUIRED`) and `reason` |
| PUT | `/admin/store-types/:storeTypeId/markets/:marketId` | `{enabled, reason?}`. Enabling a regulated type needs the same three |
| PUT | `/admin/store-types/:storeTypeId/markets/:marketId/later-orders` | **[T-ORDER-011]** `{allowed, reason?}`: whether stores of this kind may offer later times in this market (D-102); same permission as `enabled`; audited. Each `markets[]` of the list carries `laterOrdersAllowed` |

### Home banners **[Implemented]** (T-CONTENT-001, D-070)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/banners?lat&lng&marketId` | public | Banners running now by the server's clock (`startsAt` ≤ now < `endsAt`), switched on, in the one market serving the point, ordered by `position`, then age. Market resolution as `GET /stores` (409 `MARKET_AMBIGUOUS`; `[]` where nothing delivers). One linked to a store is left out unless `GET /stores` would list that store at the point; one linked to a store type unless a store of that type would be listed. `{id, imageUrl, altAr, altEn, link}`; `link` is null or `{type: STORE\|STORE_TYPE, storeId, storeTypeCode}`. Nothing about the caller is recorded |
| GET | `/store-offers?lat&lng&marketId` | public | **[Implemented, T-DESIGN-007]** `[{store, offer}]`: stores `GET /stores` would show at the point that have a running offer, open first, then nearest. `offer` is its id and names, as in `/stores/:storeId/offers` |
| GET | `/admin/markets/:marketId/banners` | `banners.manage` | Every banner not removed, in the same order: the above plus `imageFileId`, the period, `position`, `enabled`, `state` (`OFF`, `SCHEDULED`, `ACTIVE`, `ENDED`), `version`, and `link.name`, `nameAr`, `available` (false: paused, closed or switched off) |
| GET | `/admin/markets/:marketId/banner-targets?q` | `banners.manage` | `{stores, storeTypes}`: the market's branches not closed for good (at most 50, by name; `q` matches either name) and the types offered in the market |
| POST | `/admin/markets/:marketId/banners` | `banners.manage` | `{imageFileId, altAr, altEn, link?, startsAt, endsAt, position, enabled}`; instants carry an offset or `Z`; texts 1–150; `position` 0–100000; `link` `{type: STORE, storeId}` or `{type: STORE_TYPE, storeTypeCode}`. 400 `BANNER_LINK_INVALID` (unknown, another market, closed branch, type not offered), `IMAGE_NOT_USABLE` (not a finished `HOME_BANNER` upload of the caller); 404 `MARKET_NOT_FOUND`; 409 `BANNER_IMAGE_IN_USE`; 422 `BANNER_LIMIT_REACHED` (100 per market) |
| PATCH | `/admin/banners/:bannerId` | `banners.manage` | `{expectedVersion, ...any field above}`; `link: null` removes the link; a link already set is not judged again. A replaced picture is deleted. 409 `BANNER_VERSION_CONFLICT`; 404 `BANNER_NOT_FOUND` |
| POST | `/admin/banners/:bannerId/removal` | `banners.manage` | `{expectedVersion}`. The row is kept, the picture deleted; a removed banner answers 404 |

Every change writes an audit row (`banner.created`, `banner.updated` with before and after, `banner.removed`). There is no paid or promoted placement (D-073c).

### Merchants and branches **[Implemented]** (T-MERCHANT-001…004, T-AUTH-006, ADR-0011)

**Store applications (T-MERCHANT-009, [ADR-0049](adr/0049-store-applications.md)).** Customer app (`orders.own`, own application only):

| Method | Path | Notes |
|---|---|---|
| GET | `/me/merchant-application/options` | `{markets[{marketId, cities[], storeTypes[]}]}`: active cities of active markets and the active, enabled, unregulated kinds there |
| POST | `/me/merchant-application` | `{marketId, cityId, storeType, name, nameAr?, addressText, location, phone?, note?}` with `Idempotency-Key`; rate limited. 201. 403 `PHONE_NOT_VERIFIED`; 404 `CITY_NOT_FOUND`; 409 `MERCHANT_APPLICATION_EXISTS`; 422 `STORE_TYPE_NOT_AVAILABLE`, `MERCHANT_APPLICATION_LIMIT` (3 in 30 days) |
| GET | `/me/merchant-application` | The latest one: `state` (`PENDING_REVIEW`, `APPROVED`, `REJECTED`, `CLOSED`), `reason`, required `documents` with status, `consoleUrl` (from `MERCHANT_WEB_URL`, else null), `signInEmail` (null: add an email first), `mayApplyAgain`. 404 `MERCHANT_APPLICATION_NOT_FOUND` |

The console reads `GET /merchant/applications` (`merchant.portal`): the caller's applications not yet approved. Staff (`merchants.manage`): `GET /admin/merchant-applications?state&marketId&cityId&storeType` (newest 200), `GET /admin/merchant-applications/:applicationId`; decide with the merchant status route (403 `MERCHANT_APPLICATION_SELF_DECISION`, 409 `MERCHANT_APPLICANT_UNAVAILABLE`). Merchant lists and detail carry `fromApplication`. While `PENDING_REVIEW`, member and courier changes and opening a branch answer 403 `MERCHANT_NOT_ACTIVE`, as does a `PRODUCT_IMAGE`, `STORE_LOGO` or `STORE_COVER` upload.

Admin (`merchants.manage`: Operations, super admins; audited):

| Method | Path | Notes |
|---|---|---|
| GET / POST | `/admin/merchants` | List (`?status=`), create `{name, nameAr?, contactEmail?, contactPhone?, marketId}` → `PENDING_REVIEW` |
| GET | `/admin/merchants/:merchantId` | Detail with branches, members, pending invitations |
| GET | `/admin/merchants/:merchantId/account` | **D-074.** `{currency, exponent, debtMinor, limitMinor, warnAtPercent, state, limitScope, usesOwnCouriers}`; see [Store debt limit](#store-debt-limit-d-074) |
| POST | `/admin/merchants/:merchantId/status` | `{status: ACTIVE \| SUSPENDED \| REJECTED, reason}`; 409 `MERCHANT_STATE_CONFLICT` |
| POST | `/admin/merchants/:merchantId/stores` | Create branch `{name, nameAr?, kind, cityId, addressText, location, phone?, deliveryMode, inventoryMode?, prepTimeMinutes}`; `kind` is a store type code, active and enabled in the merchant's market (422 `STORE_TYPE_NOT_AVAILABLE`); `inventoryMode` defaults to the type's; 422 `STORE_CITY_OUTSIDE_MARKET`. Store responses carry `type {code, name, nameAr, icon}` |
| PATCH | `/admin/stores/:storeId/admin-settings` | `{deliveryMode}` |
| PATCH | `/admin/stores/:storeId/inventory-mode` | `{inventoryMode}`; to TRACKED creates stock rows for existing units; 409 `INVENTORY_MODE_LOCKED` while stock is reserved |
| POST | `/admin/stores/:storeId/suspension` | `{suspended, reason}` |
| POST | `/admin/stores/:storeId/pictures/:slot/removal` | T-MERCHANT-008: `slot` = `logo` \| `cover`; `{fileId, reason (3–300)}`. Deletes the file, removes it from every branch that shows it, audited `merchant.store_picture_removed` with the reason; the merchant is not told yet. 404 `STORE_PICTURE_NOT_FOUND`; 409 `STORE_PICTURE_CHANGED` when `fileId` is no longer the branch's picture. The worker removes the bytes (retried) |
| GET | `/admin/stores/:storeId/products` | T-CATALOG-005 (D-069): every product of the branch that is not deleted, active or not, in any branch state, newest first: `{id, name, nameAr, description, categoryName, categoryNameAr, isActive, requiresPrescription, imageFileId, imageUrl}`. `q` (name, English or Arabic), `requiresPrescription=true\|false`, `cursor`, `limit` (≤ 200); next page in `meta.nextCursor` |
| POST | `/admin/stores/:storeId/products/:productId/picture-removal` | T-MERCHANT-010: `{fileId, reason (3–300)}`. Deletes the picture, removes it from every product that shows it, audited `catalog.product_picture_removed` with the reason; the merchant is not told. 404 `PRODUCT_NOT_FOUND`, `PRODUCT_PICTURE_NOT_FOUND`; 409 `PRODUCT_PICTURE_CHANGED` when the merchant replaced it meanwhile |
| POST | `/admin/stores/:storeId/products/:productId/prescription-mark` | `{reason}` (3–500): sets a missing mark; audited `catalog.prescription_marked`. 404 `PRODUCT_NOT_FOUND`; 409 `PRESCRIPTION_ALREADY_MARKED` |
| POST | `/admin/stores/:storeId/products/:productId/prescription-clearance` | `{reason}` (3–500): the only way the mark is removed (merchants cannot); audited `catalog.prescription_cleared`. 404 `PRODUCT_NOT_FOUND`; 409 `PRESCRIPTION_NOT_MARKED` |
| GET / PUT | `/admin/stores/:storeId/coverage` | **Session 29 (T-GEO-008).** Delivery coverage. PUT `{mode: CITY_WIDE \| SELECTED_AREAS, includedAreaIds? (SELECTED_AREAS), excludedAreaIds? (CITY_WIDE), maxDistanceMeters? (100–100000 or null), reason}` replaces it as a whole → `{storeId, cityId, mode, includedAreaIds, excludedAreaIds, maxDistanceMeters, areas[{id, name, active, kind}], servesAnyone}`. 400 `COVERAGE_INVALID` (shape, with details), 422 `COVERAGE_AREA_OUTSIDE_CITY`. Audited `merchant.store_coverage_changed` with the reason and before/after. New branches start `SELECTED_AREAS` with no areas |
| GET | `/admin/stores/:storeId/coverage-map` | `merchants.manage`; `{storeId, location, maxDistanceMeters, areas[{id, name, active, served, boundary}]}`: the branch, its distance limit and every area of its city as GeoJSON, to draw |
| POST | `/admin/merchants/:merchantId/invitations` | `{email, role, allBranches?, storeIds?}` → token returned **once**; recent sign-in (ADR-0027) |
| DELETE | `/admin/merchants/:merchantId/members/:memberId` | Recent sign-in (ADR-0027); 422 `LAST_OWNER` |
| GET / POST | `/admin/merchants/:merchantId/documents` | **Session 33 (T-MERCHANT-005).** Verification documents, newest first (up to 200); add `{fileId, type: COMMERCIAL_REGISTRATION \| OWNER_ID \| TAX_CERTIFICATE \| ACTIVITY_LICENCE \| FOOD_SAFETY \| OTHER}` (own finished `MERCHANT_DOCUMENT` upload). 422 `FILE_NOT_ATTACHABLE`; 409 `DOCUMENT_ALREADY_ATTACHED`; 403 `MERCHANT_NOT_ACTIVE` (rejected merchant) |
| GET | `/admin/merchants/:merchantId/documents/:documentId/download` | `{url, expiresAt}` (5 min); audited (`merchant.document_viewed`) |
| POST | `/admin/merchants/:merchantId/documents/:documentId/review` | `{decision: ACCEPTED \| REJECTED, reason}`, once; 409 `DOCUMENT_ALREADY_REVIEWED`; 403 `MERCHANT_DOCUMENT_SELF_REVIEW` for staff who are members of the merchant (also on `…/withdrawal`) |
| POST | `/admin/merchants/:merchantId/documents/:documentId/withdrawal` | `{reason}`: an ACCEPTED document becomes REJECTED; 409 `DOCUMENT_NOT_ACCEPTED`; audited. If none of its type is left accepted, open branches that require it are paused; answers `pausedBranches` |
| GET / POST, GET | `/merchant/merchants/:merchantId/documents`, `/merchant/merchants/:merchantId/documents/:documentId/download` | The same list, add and download for the merchant's OWNERs only (other members 403, outsiders 404); a suspended merchant is read-only |

Merchant portal (`merchant.portal` + membership, branch scope and capability; outside scope → 404):

| Method | Path | Capability |
|---|---|---|
| GET | `/merchant/memberships` | – (own memberships, capabilities, visible branches) |
| GET / PATCH | `/merchant/stores/:storeId` | `merchant.view` / `store.settings` (`name, nameAr, phone, prepTimeMinutes, minimumOrderMinor`; T-MERCHANT-008: `logoFileId`, `coverFileId`, each a READY `STORE_LOGO` / `STORE_COVER` file the same member uploaded, or null to remove, else 400 `IMAGE_NOT_USABLE`). Store responses carry `logoFileId`, `logoUrl`, `coverFileId`, `coverUrl`. Every store response carries `timezone` (city) and `currency: {code, exponent}` (merchant market, D-004) so clients can show hours and amounts without assumptions. |
| POST | `/merchant/stores/:storeId/status` | `store.settings` (`ACTIVE` / `PAUSED`; never lifts a suspension). **Session 29:** `ACTIVE` needs delivery coverage, else 422 `COVERAGE_MISSING`. T-MERCHANT-007: also a type offered in the market (422 `STORE_TYPE_NOT_AVAILABLE`) and an ACCEPTED document of each type it requires (422 `STORE_DOCUMENTS_REQUIRED`, details list the missing types) |
| GET | `/merchant/stores/:storeId/coverage` | `merchant.view`; the branch's delivery coverage, read-only (set by Operations) |
| GET | `/merchant/stores/:storeId/coverage-map` | `merchant.view`; the same coverage as shapes for a map, read-only |
| PUT | `/merchant/stores/:storeId/hours` | `store.hours` (`{intervals: [{dayOfWeek, opens: "HH:MM", closes: "HH:MM"}]}`; 400 `INVALID_HOURS`) |
| POST / DELETE | `/merchant/stores/:storeId/closures[/:closureId]` | `store.hours` |
| PUT | `/merchant/stores/:storeId/busy` | `orders.handle` (`{minutes: 5–240 \| null}`) |
| GET | `/merchant/merchants/:merchantId/members` | `members.manage` |
| POST | `/merchant/merchants/:merchantId/invitations` | `members.manage` (MANAGER/STAFF only) |
| DELETE | `/merchant/merchants/:merchantId/members/:memberId` | `members.manage` |

Catalog and stock (merchant portal; T-CATALOG-001/002, T-INVENTORY-001):

| Method | Path | Capability | Notes |
|---|---|---|---|
| GET | `/merchant/stores/:storeId/catalog` | `merchant.view` | Categories → products → variants, option groups, options. Prices are minor-unit strings. |
| POST / PATCH | `/merchant/stores/:storeId/categories[/:categoryId]` | `catalog.manage` | 409 `CATEGORY_NAME_TAKEN` |
| POST | `/merchant/stores/:storeId/products` | `catalog.manage` | `{categoryId, name, nameAr?, description?, priceMinor, requiresPrescription?, variants?, optionGroups?}`; 400 `INVALID_PRICE` / `INVALID_OPTION_RULES`; 404 `CATEGORY_NOT_FOUND` (other branch) |
| PATCH / DELETE | `/merchant/stores/:storeId/products/:productId` | `catalog.manage` | DELETE is a soft delete. **Session 29 (T-CATALOG-003):** PATCH takes `imageFileId` (uuid or null to remove): a READY `PRODUCT_IMAGE` file uploaded by the same user, else 400 `IMAGE_NOT_USABLE`. Product views carry `imageFileId` and `imageUrl` (public URL, or null when none or the file was deleted). T-CATALOG-005: PATCH `requiresPrescription: true` marks the product; `false` on a marked product is 403 `PRESCRIPTION_CLEAR_STAFF_ONLY` (nothing in the request is applied). Product views carry `requiresPrescription` |
| PUT | `/merchant/stores/:storeId/products/:productId/availability` | `inventory.availability` | `{available, variantId?, optionId?}` |
| GET | `/merchant/stores/:storeId/inventory` | `merchant.view` | Stock per sellable unit (TRACKED branches) |
| POST | `/merchant/stores/:storeId/inventory/:itemId/adjust` | `inventory.manage` | `{onHand, reason}`; 422 `STOCK_BELOW_RESERVED` |

Invitations:

- `POST /merchant-invitations/accept` (public, auth rate limit; `{token, password, displayName}`): creates the account. 409 `INVITATION_REQUIRES_SIGN_IN` when the email already has an account.
- **Existing account (T-AUTH-019, ADR-0020, session 27), public, auth rate limit, no session issued:**
  - `POST /merchant-invitations/existing-account/code` `{token, password}` → `{challengeId}`. The invitation is checked first (422 `INVITATION_NOT_VALID`). Then the password of the account holding the invited email is checked like a login (401 `INVALID_CREDENTIALS` for unknown, locked or wrong, counted toward the login lockout; 403 `ACCOUNT_SUSPENDED`), and an `ACCEPT_INVITATION` code is sent to the invited email (429 `OTP_RESEND_TOO_SOON`, `OTP_LIMIT_REACHED`).
  - `POST /merchant-invitations/existing-account/accept` `{token, challengeId, code}` → `{merchantId}`. 422 `VERIFICATION_FAILED` for a wrong, expired or foreign code. In one transaction: invitation and code consumed, invitation re-checked, email marked verified, membership and MERCHANT role granted, audit `merchant.invitation_accepted` (`method: EMAIL_CODE`).
- `POST /me/merchant-invitations/accept` (signed in): the account's **verified** email must match (422 `EMAIL_NOT_VERIFIED` otherwise).
- **Every path re-checks the invitation at acceptance (D-022):** 403 `MERCHANT_NOT_ACTIVE` for a suspended or rejected merchant; 422 `INVITATION_NOT_VALID` for used, expired or replaced tokens, a branch in scope that moved or closed, or an inviter who may no longer invite for that role.

### Geography (admin) **[Implemented]** (T-GEO-001, T-MARKET-001, ADR-0010, ADR-0011)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/geo/choices` | `geo.manage` | What can be added: `{countries: [{code, nameEn, nameAr, dialCode, timeZones}], currencies: [{code, exponent, name}]}`. Every country, added or not; names are suggestions |
| GET / PATCH / POST | `/admin/geo/countries`, `/admin/geo/countries/:code` | `geo.manage` | **Session 17 (D-004 hierarchy).** ISO 3166-1 countries seeded INACTIVE (YE, SA, AE, OM, QA, KW, BH); POST adds any other (409 `COUNTRY_EXISTS`): `{code, nameEn, nameAr, dialCode, defaultLanguage, status, regionCount}`. PATCH any of names, `dialCode`, `defaultLanguage`, `status`; deactivating a country with active regions: 409 `CHILDREN_ACTIVE`. **Session 28 (T-GEO-011):** changing `status` needs `markets.activate` (SUPER_ADMIN; else 403 `ACTIVATION_NOT_PERMITTED`) and a `reason` (3–500; else 400 `VALIDATION_FAILED`); audited as `geo.country_activated` / `geo.country_deactivated` with the reason |
| GET / POST | `/admin/geo/countries/:code/regions` | `geo.manage` | Regions (governorates): `{code (slug, unique in the country), nameEn, nameAr, status?}`; ACTIVE needs an active country (409 `PARENT_INACTIVE`); 409 `REGION_CODE_TAKEN` |
| PATCH | `/admin/geo/regions/:regionId` | `geo.manage` | Names or status; deactivating with active cities: 409 `CHILDREN_ACTIVE`. A region never changes country |
| GET / POST | `/admin/geo/markets` | `geo.manage` | Create: `{code, name, currencyCode, cashRoundingMinor (string), status?}`. 409 `MARKET_CODE_TAKEN`, 400 `UNSUPPORTED_CURRENCY` / `INVALID_CASH_ROUNDING`. | **Session 17:** `countryCode` required (404 `COUNTRY_NOT_FOUND`); markets are always created INACTIVE (409 `MARKET_NOT_READY` for `status: ACTIVE`) |
| PATCH | `/admin/geo/markets/:marketId` | `geo.manage` | Any of `name, cashRoundingMinor, status` (rounding affects future orders only) | **Session 17:** `countryCode` can be set once for older markets (and must be, by any edit of them: 400 `COUNTRY_REQUIRED`); changing it: 409 `COUNTRY_FIXED`; ACTIVE needs an active country (409 `PARENT_INACTIVE`) | **Activation readiness:** ACTIVE also needs a courier cash limit at market scope and current market-scope delivery-fee and commission rules (fixtures count only outside production); otherwise 409 `MARKET_NOT_READY` with one detail per missing item (`cashLimit`, `deliveryFee`, `commission`, `courierPayout`, `verificationProvider`) | **Session 28 (T-GEO-011):** changing `status` needs `markets.activate` (SUPER_ADMIN; else 403 `ACTIVATION_NOT_PERMITTED`) and a `reason` (else 400); other fields stay `geo.manage`. Audited as `geo.market_activated` (with the reason and the readiness items) / `geo.market_deactivated`. Deactivation stops new business (coverage, browse, quotes) and leaves existing orders, deliveries, cash and settlement to finish |
| GET | `/admin/geo/markets/:marketId/readiness` | `geo.manage` | `{ready, items: [{key, ok, message}]}` (country, cash limit, delivery fee, commission). Readiness is checked at activation only: removing a limit or rule later does not deactivate the market (quotes then refuse) |
| GET / POST | `/admin/geo/cities` | `geo.manage` | Create: `{code, nameAr, nameEn, timezone, marketId, status?}` (market fixed once created; 404 `MARKET_NOT_FOUND`); inactive by default. 409 `CITY_CODE_TAKEN`, 400 `INVALID_CITY` / `INVALID_TIMEZONE`. | **Session 17:** `regionId` required, in the market's country (400 `REGION_NOT_IN_MARKET_COUNTRY`; database trigger too); a market without a country: 409 `MARKET_COUNTRY_REQUIRED` |
| PATCH | `/admin/geo/cities/:cityId` | `geo.manage` | Any of `nameAr, nameEn, timezone, status` | **Session 17:** `regionId` can be set once for older cities (and must be, by any edit of them: 400 `REGION_REQUIRED`); changing it: 409 `REGION_FIXED`; ACTIVE needs an active region (409 `PARENT_INACTIVE`) |
| GET / POST | `/admin/geo/cities/:cityId/service-areas` | `geo.manage` | Create: `{name, boundary, status?}`. `boundary` is a GeoJSON Polygon or MultiPolygon with **[lng, lat]** positions; returned as MultiPolygon with `areaKm2`. 400 `INVALID_BOUNDARY` (with the PostGIS reason), 409 `SERVICE_AREA_NAME_TAKEN`. |
| PATCH | `/admin/geo/service-areas/:areaId` | `geo.manage` | Any of `name, boundary, status` |

`geo.manage` is held by OPS_ADMIN and SUPER_ADMIN (D-017c). Geo routes accept JSON bodies up to 512 kB (detailed boundaries); every other route is limited to 100 kB (413 `PAYLOAD_TOO_LARGE`). Points elsewhere in the API stay `{lat, lng}` objects. Only GeoJSON uses `[lng, lat]` arrays.

While a session's MFA state is `PENDING_VERIFICATION` or `ENROLLMENT_REQUIRED`, every non-public route returns 403 `MFA_REQUIRED`. The exceptions are the routes marked "MFA may be pending" (and, while enrolment is required, the enrolment and step-up routes).

**Merchant owners (D-061a, `MERCHANT_OWNER_MFA_REQUIRED`):** an owner signs in to the merchant console as `ENROLLMENT_REQUIRED` until they have a factor. Wherever owner rights are used, from any application, a membership of role `OWNER` counts only when the account has a factor and this session verified it; otherwise 403 `MFA_REQUIRED` with `details[{field:"mfa", issue:"ENROLLMENT_REQUIRED"|"PENDING_VERIFICATION"}]`, and the membership and its branches are left out of lists and realtime rooms. Managers and staff are not affected.

### Pricing rules (admin) **[Implemented]** (T-PRICING-003, D-011)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/pricing/rules?marketId` | `pricing.manage` | All versions of delivery-fee and commission rules in a market |
| POST | `/admin/pricing/delivery-fee-rules` | `pricing.manage` | `{scope, scopeId, originAreaId?, deliveryFeeMinor, validFrom?, fixture?, note?}`; the next version for that scope. Scope `ZONE_PAIR`: `scopeId` is the customer's zone, `originAreaId` (required) the branch's zone, both of one city. 404 `PRICING_SCOPE_NOT_FOUND`; 422 `PRICING_FIXTURE_NOT_ALLOWED` in production |
| POST | `/admin/pricing/commission-rules` | `pricing.manage` | `{scope, scopeId, storeKind?, strategy: PERCENTAGE\|FIXED, rateBps?, fixedMinor?, promotional?, validUntil?, validFrom?, fixture?, note?}`. Scope `CATEGORY`: `scopeId` is the market and `storeKind` (an active store type code) is required. A promotion needs `validUntil`; retiring it ends it early |
| GET | `/admin/pricing/scopes?marketId` | `pricing.manage` | Currency, cities, areas, merchants and branches of the market, and every store type |
| GET | `/admin/pricing/commission-effective?storeId&serviceAreaId?` | `pricing.manage` | The rule that applies to a branch now, each level with its versions (`CURRENT, SHADOWED, SCHEDULED, ENDED`) and the areas of the branch's city that have their own rule |
| POST | `/admin/pricing/delivery-fee-rules/:id/retire`, `/admin/pricing/commission-rules/:id/retire` | `pricing.manage` | Sets `validUntil` once; values never change (new version instead) |

Scopes: `STORE > MERCHANT > ZONE_PAIR (delivery fee only) > SERVICE_AREA > CITY > CATEGORY (commission only) > MARKET` (most specific wins; within a scope the newest valid version). No rule → 422 `PRICING_NOT_CONFIGURED` at quote time. `pricing.manage` is held by FINANCE and SUPER_ADMIN.

### Stores and catalog (public browse) **[Implemented]** (T-CATALOG-004)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/store-types?lat&lng&marketId` | public | T-MERCHANT-007: the types enabled and active in the market at the point that have a visible branch, in order: `{code, name, nameAr, icon, branchCount}`. Market resolution as `GET /stores` |
| GET | `/stores?lat&lng&type&q&marketId` | public | T-MERCHANT-008: each branch carries `logoUrl` and `coverUrl` (public picture or null), here, filtered, and on `/stores/:storeId`. **DC-003 (session 16):** branches of **one** market whose active cities' active areas cover the point; merchant, branch and market ACTIVE; only branches that can deliver: a `STORE_ONLY` branch is listed only while an approved courier of its merchant covers it (T-DELIVERY-011). Where markets overlap and no `marketId` is given: **409 `MARKET_AMBIGUOUS`** (details list `"<marketId> <name>"`); a `marketId` that does not deliver to the point returns `[]`. `openNow {open, reason}`, `currency`, `timezone`, hours. `type` is any store type code (unknown: `[]`). Each branch carries `kind` and `type {code, name, nameAr, icon, asksMissingItems}`; a type not offered in the market hides its branches. A type that hides the address answers `addressText: ""` and a location rounded to 2 decimals, here, on `GET /stores/:storeId` and as the tracking `store` point. Tracking also answers no courier position (`NOT_STARTED`) within 1,000 m of such a pickup point, and sends no live event. `minimumOrderMinor` is the effective minimum a quote would require: the branch's own, or the platform's `order.minimum` for the delivery zone, city or market where higher **T-PRICING-006:** every store card for a delivery point (this list, filtered, `/search` and `/me/favourite-stores`) carries `deliveryFeeMinor`: the fee a quote for that point charges now, `"0"` for free, null when no fee rule applies **D-175:** each branch carries `arrival {fromMinutes, toMinutes}` for the asked point, null where staff switched it off. |
| GET | `/stores?…&openNow&minRating&limit&cursor` | public | **T-MOBILE-010.** The same branches, filtered and paged. Giving any of the four switches to: open first, then nearest, then id (nearest is measured to the rounded point where the type hides the address); `data` stays an array and `meta.nextCursor` (opaque, send back with the same filters) is null on the last page; 400 `INVALID_CURSOR`. `openNow=true` keeps branches taking orders now; `minRating` (1–5) keeps branches whose public rating is at least that (unrated ones are left out); `limit` 1–50, default 50. A closed card carries `opensNext {inDays 0–6, dayOfWeek, time}` in the branch's local time, or null. "Open" is judged at the first page's time for up to 15 minutes, so a scroll does not reshuffle. Without the four: every branch by name (at most 100), as before |
| GET | `/search?lat&lng&q&marketId&type&limit&cursor` | public | **T-CATALOG-006.** Branches `GET /stores` would list at the point (same market, coverage and type rules, 409 `MARKET_AMBIGUOUS`; `[]` where nothing delivers) whose name matches, or that sell a matching product (active, available, in an active category). `q`: 2–60 characters and at most 6 words after normalising (400 `SEARCH_QUERY_INVALID`); every word must appear inside the English or Arabic name of a store, or inside the names or description of a product, any order; letter case, diacritics, tatweel, alef forms, ى/ي, ة/ه, hamza carriers and Arabic-Indic digits do not matter; `%`, `_`, `\` are plain characters. Each result: `{store, products, moreProducts}`: `store` is the list's card; `products` up to 3 matches, by name first, `{id, name, nameAr, description, priceMinor, imageUrl, requiresPrescription, available}` (price: the cheapest available variant's; `description`: null when the names alone match). Order: open first, then a store name starting with the text, one containing it, a product name match, a match that needs a product description; then nearest (rounded point where the address is hidden), then id. `limit` 1–20, default 20; `meta.nextCursor` (same search), 400 `INVALID_CURSOR`. 503 `SEARCH_TIMEOUT` when a search statement passes 2 s |
| GET | `/coverage?lat&lng` | public | `{covered, ambiguous, markets: [{marketId, marketCode, marketName, currencyCode}]}`: the active markets delivering to the point (session 16) |
| GET | `/stores/:storeId` | public | 404 `STORE_NOT_FOUND` when paused, closed, suspended, or the merchant or its market is not active. No delivery point, so `minimumOrderMinor` carries the city or market floor, not a zone's. `deliveryFeeMinor` is absent for the same reason (T-PRICING-006) With `lat` and `lng` (both or neither) it adds `arrival` (D-175); whether the branch delivers there is the quote's word. |
| GET | `/stores/:storeId/products?categoryId&q` | public | Only active, available products in active categories; variants and options carry `isAvailable`; `imageUrl` (public picture or null, session 29); `requiresPrescription` (T-CATALOG-005: listed, but cannot be ordered) |
| GET | `/products/:productId` | public | Includes option groups; 404 `PRODUCT_NOT_FOUND` when hidden |
| GET | `/categories?storeId` | public | Active categories only |

### Cart, checkout and orders (customer) — cart and quote **[Implemented]** (T-CART-001, T-PRICING-002)

Cart and quote routes need `orders.own` (customer accounts). Quote errors (422 unless noted): `CART_EMPTY`, `PAYMENT_METHOD_UNAVAILABLE` (also ONLINE for a `STORE_ONLY` or `STORE_FIRST_THEN_PLATFORM` branch unless the market policy `payments.online_store_courier` is on, D-056), `DELIVERY_UNAVAILABLE` (a `STORE_ONLY` branch with no approved courier covering it; re-checked when the order is created), `STORE_UNAVAILABLE`, `STORE_CLOSED`, `STORE_BUSY`, `OUTSIDE_SERVICE_AREA`, `ADDRESS_MARKET_MISMATCH` (the branch is in another market than the address), `ADDRESS_MARKET_UNAVAILABLE` (the bound market no longer serves the pin), `MARKET_AMBIGUOUS` (409, unbound address where markets overlap), `ITEM_UNAVAILABLE`, `INVALID_SELECTION`, `INSUFFICIENT_STOCK`, `MINIMUM_ORDER_NOT_MET`, `PRICING_NOT_CONFIGURED`, `PRESCRIPTION_REQUIRED`; 404 `ADDRESS_NOT_FOUND`. T-CATALOG-005 (D-069): a product that needs a prescription is refused with 422 `PRESCRIPTION_REQUIRED` (`details: [{field: <productId>, issue: <product name>}]`) when it is added to a cart, when its cart quantity is changed, when quoted and when ordered; `GET /cart` shows the line with `available: false`, `unavailableReason: "PRESCRIPTION_REQUIRED"` and its `productName`. The quote returns every component as minor-unit strings, including the signed `cashRoundingMinor`; commission is never shown to customers.


| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/cart` | C | **[Implemented]** |
| POST | `/cart/items` | C | **[Implemented]** Rejects items from another store (`CART_STORE_MISMATCH`) unless `replaceCart=true` |
| PATCH / DELETE | `/cart/items/:itemId` | C | **[Implemented]** 404 `CART_ITEM_NOT_FOUND` for other customers' items |
| DELETE | `/cart` | C | **[Implemented]** Empty the cart |
| POST | `/checkout/quote` | C | **[Implemented]** `{addressId, paymentMethod, promoCode?}` → server-computed quote with `quoteId`, `expiresAt` and `onlineAvailable` (whether this order could be paid online, whatever method was asked for; T-PAYMENT-010), `discount {label, labelAr, amountMinor} \| null`, `promoNotice` and each line's `discountShareMinor` (see [offers and promo codes](#offers-and-promo-codes-t-promo-001-adr-0048)) |
| POST | `/orders` **(I)** | C | **[Implemented]** Body `{ quoteId, addressId, paymentMethod, notes?, missingItemsPolicy? }`; never accepts totals. `customerPaysWithMinor?` (cash only): which note the customer will pay with; 422 `PAYS_WITH_TOO_LOW` below the total, `PAYS_WITH_TOO_HIGH`, `PAYS_WITH_NOT_CASH`. The order view returns `customerPaysWithMinor`, `customerPaysExact` (the stored amount was the original total: clients show the choice, and couriers get the current cash with change 0) and, once cash is collected, `cashCheck {dueMinor, recordedMinor, differenceMinor, answer, customerAmountMinor, tipAmountMinor, answeredAt, canAnswer, canTip, answerBy}`. 201 with the order (a retry with the same key replays it, header `Idempotent-Replayed: true`). 409 `QUOTE_CHANGED` with `details: [{field: "quoteId", issue: <fresh quote id>}, {field: "reason", issue: "changed"\|"expired"}]` — show the fresh quote (`GET /checkout/quotes/:id`) and retry (the same key is allowed). 403 `PHONE_NOT_VERIFIED`, 422 `CASH_ORDER_LIMIT`, `CASH_ORDER_VALUE_LIMIT`, `CASH_ORDER_FREQUENCY_LIMIT` (D-021, see [cash order limits](#t-order-010-cash-order-limits)), 400 `MISSING_ITEMS_POLICY_REQUIRED` (grocery, D-015), 409 `QUOTE_ALREADY_USED`, plus the quote errors **T-ORDER-017:** `deliveryInstructions?`: any of `CALL_ON_ARRIVAL`, `DO_NOT_RING`, each once (else 400). The order view returns them in `address.deliveryInstructions` (empty when none) |
| GET | `/checkout/quotes/:quoteId` | C (own) | **[Implemented]** A stored quote |
| GET | `/checkout/windows?storeId` | C | **[T-ORDER-011]** `{offered, windows[]}`: the one-hour windows a customer may choose (see [orders for a later time](#orders-for-a-later-time-t-order-011)) |
| POST | `/orders/:orderId/reorder` | C (own) | **[Implemented]** Fill the cart again from a finished order (see [order again](#favourite-stores-and-order-again-t-mobile-011)) |
| GET | `/orders`, `/orders/:orderId` | C (own) | **[Implemented]** Other customers' orders return 404; `customerStatus` computed on the server. List rows carry the store's names, logo and icon, the items, `payableMinor` with `currencyExponent`, and `readyAround`: acceptance plus the store's preparation time, only while it prepares and is not past; an estimate, not a promise **D-175:** `arrival {fromMinutes, toMinutes, earliest, latest, isLate}` as shown when ordering: the times are null until the store accepts; null for a later time and once the order ended. The quote has `arrival {fromMinutes, toMinutes}`; merchant and admin orders carry the same field. |
| POST | `/orders/:orderId/cancel` **(I)** | C (own) | **[Implemented]** `{expectedStatus?, note?}`; free in AWAITING_PAYMENT/PLACED (D-007); 403 `ORDER_ACTION_NOT_ALLOWED` after acceptance (ask support); 409 `ORDER_STATE_CONFLICT` for a stale view |
| GET | `/orders/:orderId/status-history` | C (own) | **[Implemented]** |
| GET | `/orders/:orderId/timeline` | C (own) | **[Implemented, T-DESIGN-007]** `[{step, at}]`, oldest first: `PLACED`, `ACCEPTED`, `COURIER_FOUND`, `PREPARING`, `READY`, `COURIER_AT_STORE`, `ON_THE_WAY`, `DELIVERED`, `ENDED`. Only steps that happened; never who the courier is. Clients ignore a step they do not know |
| POST | `/orders/:orderId/cash-answer` **(I)** | C (own) | **[T-PAY-CASH-005]** `{answer: CORRECT\|TIP\|NOT_TIP\|WRONG, recordedMinor, customerAmountMinor?}` → the order. Once, within policy `payments.cash_answer` of the collection. 409 `CASH_ANSWER_NOT_AVAILABLE` (online, voided, not delivered), `CASH_ALREADY_ANSWERED`, `CASH_ANSWER_CLOSED`, `CASH_ANSWER_AMOUNT_CHANGED` (the recorded amount is not the one sent), `CASH_ANSWER_TIP_REFUNDED` (TIP when a refund of the payment is reserved or paid; lock order order → payment, as the refunds); 422 `CASH_ANSWER_EXTRA_UNNAMED` (CORRECT when more than due), `CASH_ANSWER_NO_EXTRA` (TIP/NOT_TIP otherwise), `CASH_ANSWER_AMOUNT_INVALID`. Changes no money; no answer means an overpayment |
| GET | `/orders/:orderId/receipt` | C (own) | **[Implemented]** Receipt of a delivered order; 409 `RECEIPT_NOT_AVAILABLE` before that (see [order receipt](#order-receipt-t-order-014)) |
| GET | `/orders/:orderId/receipt/file` | C (own) | **[Implemented]** The same receipt as a PDF in the platform's design (see [order receipt](#order-receipt-t-order-014)) |
| GET | `/orders/:orderId/delivery-pin` | C (own) | **[Implemented, session 25, D-025, ADR-0018]** `{pinRequired, confirmationId, state, expiresAt, attemptsLeft}`; never the code. `state` is null before a courier is assigned and after the delivery |
| POST | `/orders/:orderId/delivery-pin` | C (own) | **[Implemented, session 25]** Issues a new 6-digit code (session 28; `issuesLeft` in every view; 409 `PIN_ISSUE_LIMIT` after the confirmation's limit) and returns it **in this response only** (`pin`); the previous code stops working; wrong attempts still count. Not idempotent-replayed (the response holds the code). 409 `PIN_LOCKED`, `HANDOVER_ALREADY_CONFIRMED`, `PIN_NOT_AVAILABLE` |
| GET | `/orders/:orderId/tracking` | C (own) | **[Implemented, T-MOBILE-004]** `{state: NOT_STARTED\|ON_THE_WAY\|UNAVAILABLE\|ENDED, position: {lat,lng,recordedAt}\|null, destination, store\|null, straightLineMeters\|null, staleAfterSeconds, minIntervalSeconds, asOf}`; `Cache-Control: no-store`. A position only while the delivery is `EN_ROUTE` (or `PICKED_UP`, policy `delivery.tracking`), from the current courier's accepted fix, taken after pickup and their assignment, younger than the limit, and only if that courier holds no other delivery. Rounded; distance is a straight line (D-020). 404 for others' orders |
| GET | `/orders/:orderId/courier` | C (own) | **[Implemented, T-DELIVERY-015]** The courier who has the order now, or null: `{name, vehicleType, phone, chat, unread}`. First name only; `name` and `phone` are null and `chat` false where policy `delivery.contact` says so. Null before an assignment and after the delivery ends; `no-store` |
| GET | `/orders/:orderId/messages` | C (own) | **[Implemented, T-DELIVERY-015]** `{open, messages: [{id, mine, body, createdAt, seen}]}`, oldest first, only of the courier who has the order now. `{open: false, messages: []}` once it ended |
| POST | `/orders/:orderId/messages` **(I)** | C (own) | **[Implemented, T-DELIVERY-015]** `{body}` (1–500 characters after trimming) → 201 and the conversation. 409 `DELIVERY_CHAT_CLOSED`; 429 `DELIVERY_MESSAGES_HOURLY_LIMIT` |
| POST | `/orders/:orderId/messages/seen` | C (own) | **[Implemented, T-DELIVERY-015]** `{lastMessageId}`: marks the courier's messages up to it as seen |
| POST | `/orders/:orderId/review` | C (own) | **[Planned]** T-REVIEW-001 |
| POST | `/support/tickets` | C / M / K | **[Implemented]** See [Support and audit](#support-tickets-and-audit-log-t-support-001-t-web-009) |

### Merchant

All merchant routes are scoped by membership. Branch routes carry the branch in the path (`/merchant/stores/:storeId/…`); `GET /merchant/orders` takes a required `storeId` query parameter.

| Method | Path | Notes |
|---|---|---|
| GET | `/merchant/orders?storeId&status` | **[Implemented]** `orders.handle` in the branch (404 outside it). Every `PLACED` order comes first, by the earliest acceptance deadline (at most 500), so newer orders never push a waiting one off; then the newest 100 others (with `status`, only that status). `itemCount` = units; `secondsToAccept` by the server clock (PLACED only); `deliveryStatus` and `deliveryIncident` `{cause, open, returnConfirmed}` (null without a failed delivery) |
| GET | `/merchant/orders/waiting` | **[Implemented, T-ORDER-016]** `orders.handle`. Orders that wait for an answer in every store where the caller may answer orders (none otherwise), at most 50, overdue reminders first, then the earliest deadline: `{items: [{orderId, orderNumber, storeId, storeName, secondsToAccept, secondsToReminder}]}`. Seconds are by the server clock; `secondsToReminder` 0 means the reminder time has passed. An order with a pending amendment is not listed (D-120). The portal polls it every 5 s (10 s while the live connection is up) |
| GET | `/merchant/orders/upcoming?storeId` | **[T-ORDER-011]** `orders.handle`. Open orders for later, by start time (at most 200) |
| GET | `/merchant/orders/affected?storeId&startsAt&endsAt` | **[T-ORDER-011]** `store.hours`. Open later orders a closure of that period would hit (both times or neither; without them, every known closure). Closes and cancels nothing |
| GET | `/merchant/orders/to-start` | **[T-ORDER-011, D-116]** `orders.handle`, across the member's branches. Accepted later orders whose `startBy` is at most 15 minutes away or past (at most 50): `{orderId, orderNumber, storeId, storeName, deliveryWindow, startBy, secondsToStart}` |
| GET | `/merchant/orders/cancelled-alerts` | **[D-134]** `orders.handle`, checked at read time. The member's unread alerts about accepted later orders the customer or support cancelled (D-140; at most 50): `{notificationId, orderId, orderNumber, storeId, storeName, deliveryWindow, cancelledBy, cancelledAt}`, `cancelledBy` is `CUSTOMER` or `SUPPORT`. Dismiss with `POST /me/notifications/:notificationId/read` |
| GET, POST | `/merchant/orders/:orderId` and its actions | Another merchant's order answers like an unknown one: 404 `ORDER_NOT_FOUND` (confirm return: `INCIDENT_NOT_FOUND`) (T-SEC-001) |
| GET | `/merchant/orders/:orderId` | **[Implemented]** Items with options, notes, missing-items choice, totals (incl. the cash rounding line), payment, history. No customer address or phone (D-023): whoever delivers sees them in the courier app |
| GET | `/merchant/orders/:orderId/receipt` | **[Implemented]** The customer's receipt, the same body and nothing more; `orders.handle` in the order's branch (404 outside it); 409 `RECEIPT_NOT_AVAILABLE` |
| GET | `/merchant/orders/:orderId/receipt/file` | **[Implemented]** The same receipt as a PDF |
| POST | `/merchant/orders/:id/accept\|reject\|start-preparing\|ready` **(I)** | **[Implemented]** Body `{expectedStatus?, note?}` (+ `reasonCode` for reject: `OUT_OF_STOCK, TOO_BUSY, CLOSING, CANNOT_PREPARE, OTHER`). 409 `ORDER_STATE_CONFLICT` on an invalid or stale state; 409 `ACCEPTANCE_DEADLINE_PASSED` after the D-006 deadline |
| POST | `/merchant/orders/:id/unavailable-items` **(I)** | **[Implemented, D-015 part 2]** `orders.handle` in the order's branch. Body `{ expectedStatus?, items: [{ orderItemId, unavailableQuantity }] }`; Idempotency-Key required. PLACED before the D-006 deadline only. REMOVE_AND_CONTINUE inserts an approved revision and reduces stock and expected cash in one transaction; minimum failure or empty remainder cancels. CANCEL_ORDER cancels. ASK_ME creates a pending amendment when the market has an `ordering.amendments` policy, else 409 `AMENDMENT_POLICY_NOT_CONFIGURED` (see [pending amendments](#t-order-008-pending-amendments)). Older orders without a preference → 409 `MISSING_ITEMS_POLICY_REQUIRED`; the branch may reject. Online → 409 `ONLINE_REVISION_UNSUPPORTED`. 409 `ORDER_STATE_CONFLICT`, `ACCEPTANCE_DEADLINE_PASSED`, `REVISION_TOTAL_INCREASE`; 400 `UNAVAILABLE_QUANTITY_INVALID`. Customer and merchant read views show effective quantities and totals plus `confirmedPayableMinor` from the original snapshot. |
| – | `/merchant/stores/:storeId/categories`, `…/products` | **[Implemented]** See the catalog table above (option groups are part of the product body; there are no separate option-group routes) |
| POST | `/merchant/stores/:storeId/inventory/:itemId/adjust` | **[Implemented]** `{onHand, reason}`; creates a movement |
| – | `/merchant/stores/:storeId` (and `/hours`, `/closures`, `/busy`, `/status`, `/coverage`) | **[Implemented]** See the merchant portal table above |
| – | `/merchant/merchants/:merchantId/members`, `…/invitations` | **[Implemented]** See above (`members.manage`) |
| GET | `/merchant/merchants/:merchantId/settlements` (and `/:statementId`) | **[Implemented, T-SETTLEMENT-004 R4, R6]** The merchant's own statements; see [Settlement statements](#settlement-statements-t-settlement-004-r4-r5) |
| POST | `/files/uploads` | **[Implemented]** Presigned upload; see [Files](#files-implemented-session-28-t-storage-001-adr-0022) |

### Catalogue import from a file **[Implemented]** (T-CATALOG-007, D-070)

All three need `merchant.portal` and the member's `catalog.manage` in the branch (outside the member's scope: 404; branch staff: 403).

| Method | Path | Body / result |
|---|---|---|
| GET | `/merchant/stores/{storeId}/catalog/import/file?language=en\|ar` | `{fileName, content, rows}`: the branch's products as CSV text (byte-order mark, comma, every cell quoted). Only the titles when the branch has no products. A cell a spreadsheet would run as a formula starts with `'`, removed again on upload |
| POST | `/merchant/stores/{storeId}/catalog/import/preview` | `{fileBase64}` → `{fingerprint, currency, rowCount, unchanged, newCategories, creates, updates (old and new values), errors [{row, column, code, message}] (first 500), errorCount, canImport}`. Saves nothing |
| POST | `/merchant/stores/{storeId}/catalog/import` | `{fileBase64, fingerprint}` + `Idempotency-Key` → `{createdProducts, updatedProducts, createdCategories}`. One transaction: all or nothing, with the audit rows (`catalog.imported` and one per change) |

**The file.** UTF-8 CSV, with or without a byte-order mark; separator comma, semicolon or tab (also Excel's `sep=` line). `.xlsx` is not accepted: the repository has no library that reads it safely. At most 512 KB and 2,000 rows. Columns, by English or Arabic title, in any order: `product_id`, `variant_id`, `category`, `category_ar`, `name`, `name_ar`, `description`, `variant`, `variant_ar`, `price`, `requires_prescription` (yes/no, نعم/لا). A missing column is like empty cells. An unknown title refuses the file.

**How rows meet products.**
- A row **with `product_id`** edits that product of this branch. Names never match anything.
- A row **without** it is a new product; `category`, `name` and `price` are required. If its category already has a product of that name, it is an error (download the file to get the ids), so a hand-written file cannot be imported twice.
- A **product with sizes** has one row per size (`variant_id`); product columns repeated on its rows must agree. A new product takes its sizes from several rows with the same category and name.
- An **empty cell changes nothing**. A product the file does not mention is left as it is. Nothing is ever deleted, hidden, marked sold out, or restocked; choice groups and pictures are not in the file. New products in a `TRACKED` branch start with 0 stock.
- A new category name is created. A file does not rename categories.
- `requires_prescription`: `yes` marks; `no` on a marked product is refused (only platform staff clear it, D-069).
- A file does not add sizes to, or remove them from, an existing product (D-080). A new product with sizes shows the lowest size price as its own (D-081).

**Amounts** are read as text into minor units with the currency's decimals, never through floating point. Western, Arabic-Indic and Persian digits; `.` or `٫` before the decimals. `٬` groups thousands; `,` does so only when it cannot be read as a decimal (`1,500.00`, `1,234,567`). Refused, never rounded: more decimals than the currency has, `1,500`, `12,50`, signs, spaces, currency codes, more than 10^15 minor units.

**Confirming.** The server reads the file again and plans it against the catalogue as it then is. The fingerprint covers the file and every category, product and size the plan can read (not the sold-out switches). Anything else: 409 `CATALOG_CHANGED`. The same key replays the first result (`Idempotent-Replayed`). The save holds the branch lock and the rows of the categories and of the products named in the file.

File errors are 400: `IMPORT_EMPTY`, `IMPORT_TOO_LARGE`, `IMPORT_TOO_MANY_ROWS`, `IMPORT_NOT_CSV`, `IMPORT_NOT_UTF8`, `IMPORT_BROKEN_QUOTES`, `IMPORT_UNKNOWN_COLUMN`, `IMPORT_DUPLICATE_COLUMN`, `IMPORT_EXTRA_CELLS`. On confirm, 422 `IMPORT_HAS_ERRORS` or `IMPORT_NOTHING_TO_CHANGE`.

Row codes: `REQUIRED`, `TOO_LONG`, `INVALID_CHARACTERS`, `INVALID_AMOUNT`, `AMBIGUOUS_AMOUNT`, `TOO_PRECISE`, `AMOUNT_TOO_LARGE`, `INVALID_YES_NO`, `PRODUCT_NOT_FOUND`, `VARIANT_NOT_FOUND`, `ALREADY_EXISTS`, `DUPLICATE_ROW`, `CONFLICTING_ROWS`, `CANNOT_CHANGE_SIZES`, `SIZE_ID_REQUIRED`, `DUPLICATE_SIZE_NAME`, `TOO_MANY_SIZES`, `AMBIGUOUS_CATEGORY`, `CATEGORY_CANNOT_BE_RENAMED`, `PRESCRIPTION_CLEAR_STAFF_ONLY`.

Measured once in the development container (grocery branch, PostgreSQL in Docker): preview of 2,000 rows 0.1 s; saving 2,000 new products 26 s; saving 2,000 price changes 4 s. The save's limit is 60 s; while it runs, buyers of the products the file names wait.

### Courier **[Implemented, session 13]** (T-DELIVERY-001…007; permission `courier.work`)

| Method | Path | Notes |
|---|---|---|
| POST / GET | `/me/courier-application` | Any signed-in account with a verified phone: `{cityId, vehicleType}` → APPLIED. 403 `PHONE_NOT_VERIFIED`, 409 `COURIER_APPLICATION_EXISTS` |
| GET | `/me/courier-application/cities` | **T-MOBILE-008.** Any signed-in account: the cities an application can name (active city in an active market), `[{id, nameAr, nameEn}]` |
| GET | `/courier/me` | Profile, status, availability, latest position |
| PUT | `/courier/me/availability` | `{available}`; 403 `COURIER_NOT_APPROVED` |
| POST | `/courier/me/location` | Per-courier limit: 6 reports per 15 s by default (`COURIER_LOCATION_RATE_LIMIT_PER_15_SECONDS`); excess returns 429 `RATE_LIMITED` with `Retry-After` and is not stored. `{lat, lng, recordedAt}` while online or delivering → `{accepted, flag}` (`STALE` / `IMPLAUSIBLE_SPEED` stored, not used); 409 `COURIER_NOT_ON_DUTY`, 400 `INVALID_LOCATION_TIME` |
| GET | `/courier/offers/current` | The pending offer or null: store, straight-line distances, cash to collect with `currencyExponent` (session 22), `secondsLeft` (server clock), and `payoutMinor`, the courier's pay fixed when offered (session 24, D-011; null only for older offers). `arrival` (optional, D-175): `{earliest, latest, isLate}`, when the customer expects the order, or null for an order without an arrival time. `additions` (T-DELIVERY-012): the rates that could apply, fixed with the offer and used for the calculation if accepted, `{waiting: {perMinuteMinor, graceMinutes, capMinor}\|null, failedDeliveryMinor, returnTripMinor}`, or null when none is set (always on the store leg). No customer data (D-023) |
| POST | `/courier/offers/:offerId/accept` **(I)** | Atomic; 409 `OFFER_NOT_AVAILABLE` / `DELIVERY_ALREADY_ASSIGNED` / `COURIER_HAS_ACTIVE_DELIVERY`, 403 `COURIER_NOT_ELIGIBLE`, 422 `CASH_EXPOSURE_LIMIT` (only when a limit is configured) |
| POST | `/courier/offers/:offerId/decline` | The next courier is offered |
| GET / POST | `/courier/me/own-change` | **T-PAY-CASH-005.** Platform courier's own change money (D-074f). GET: `{maximumMinor, currency, currencyExponent, businessDate, declaredMinor, declaredAt}` or null when policy `courier.own_change` is not set (or a merchant courier). POST `{amountMinor}`: the latest of the local day counts; 422 `OWN_CHANGE_NOT_ENABLED`, `OWN_CHANGE_TOO_HIGH`, `OWN_CHANGE_PLATFORM_ONLY`. Never blocks going on duty; never enters cash held, limits or books |
| (both offer and current delivery) | | `customerPaysWithMinor`, `changeNeededMinor`: computed from the current cash to collect; both null when not said or when the note no longer covers it. The current delivery only: `customer.deliveryInstructions` (T-ORDER-017); an offer never carries them |
| GET | `/courier/deliveries/current` | Active delivery with customer name, phone, address and items (only during the assignment); cash with `currencyExponent` (session 22); `payoutMinor` fixed at acceptance (session 24); `pinRequired` and `handover: {state: NOT_ISSUED\|ACTIVE\|EXPIRED\|LOCKED\|CONFIRMED, attemptsLeft}\|null` (session 25, D-025), never the code. **T-SUPPORT-002:** also `orderId`, so a support ticket can name the order. `arrival` (optional, D-175) as on the offer. |
| POST | `/courier/deliveries/:id/arrived\|picked-up\|departed\|delivered\|failed\|release` **(I)** | Body `{expectedStatus?}`; `delivered` adds `{collectedMinor, changeReturnedMinor?, disputed?, pin?}` → `collectionOutcome` (`pin`: the customer's 6 digits when `pinRequired`; 422 `PIN_REQUIRED`, `PIN_INCORRECT` with `attemptsLeft` in details, `PIN_EXPIRED`, `PIN_NOT_ISSUED`; 409 `PIN_LOCKED`. Wrong codes count even though the request fails, ADR-0018); `failed` adds `{cause, contactAttempts?, note?}` (D-009); `release` `{reason?}` before pickup only. 409 `ASSIGNMENT_NOT_CURRENT`, `DELIVERY_STATE_CONFLICT`, `ORDER_NOT_READY`, `RELEASE_NOT_ALLOWED`; 422 `CONTACT_ATTEMPTS_REQUIRED`, `WAIT_REQUIRED` |
| POST | `/courier/deliveries/:deliveryId/route` | `courier.work`, the courier holding it. Body `{lat, lng}` (where they are; a POST so that it is in no address or log) → the road route to the next stop, or null `route` without a routing provider or a road. Distances are unverified: never used for money ([maps.md](maps.md)) |
| GET | `/courier/deliveries/:deliveryId/messages` | T-DELIVERY-015 (`courier.work`, the courier holding it). As the customer's route; another courier gets 404, and one who no longer has it an empty, closed conversation. `/courier/deliveries/current` adds `messages: {chat, unread}` |
| POST | `/courier/deliveries/:deliveryId/messages` **(I)** | `{body}`; the same limits and errors as the customer's |
| POST | `/courier/deliveries/:deliveryId/messages/seen` | `{lastMessageId}` |
| GET | `/courier/cash` | My platform cash (T-SETTLEMENT-009): `{kind, employerName, currency, currencyExponent, heldMinor, openOrderCount, openOrders[≤200], openShortages[], awaitingAnswer[]}`. Cash of store deliveries belongs to the store and is not shown |
| GET | `/courier/cash/hand-ins?limit&cursor` | My hand-ins, newest first (`meta.nextCursor`): receipt number, date, amount, receiver's display name, orders, my answer |
| POST | `/courier/cash/hand-ins/{id}/answer` | `Idempotency-Key`. `{answer: CONFIRMED\|DISPUTED, claimedMinor?, note?}`; a dispute needs both (400 `INVALID_AMOUNT`, `REASON_REQUIRED`; 422 `DISPUTE_AMOUNT_MATCHES`). One answer, never changed (409 `HAND_IN_ALREADY_ANSWERED`); another courier's: 404 `HAND_IN_NOT_FOUND` |
| GET | `/courier/earnings?since=` | **Implemented (session 24, T-DELIVERY-010).** Deliveries handed to the customer since `since` (at most 31 days back, else 400): `{since, currency, currencyExponent, totalMinor, count, deliveries[≤200]: {deliveryId, storeName, deliveredAt, payoutMinor}, additionsMinor, additions[]}`. `totalMinor` counts platform-leg deliveries handed to the customer; approved extra pay (waiting, failed delivery, return trip, bonus; T-DELIVERY-012) is listed separately in `additions` |
| GET, POST | `/courier/deliveries/:deliveryId/incident-evidence` | T-DELIVERY-014 (`courier.work`). The courier holding a failed delivery lists and attaches their own files while the incident is open: `{fileId, note?}` of an own `INCIDENT_EVIDENCE` upload; 404 `INCIDENT_NOT_FOUND` for another courier; 409 `INCIDENT_ALREADY_RESOLVED`, `EVIDENCE_FILE_USED`; 422 `EVIDENCE_LIMIT_REACHED` (20) |
| POST | `/courier/deliveries/:deliveryId/incident-evidence/:evidenceId/supersede` | `{reason}`: marks an own file as wrong (kept) while open |
| GET | `/courier/history` | **[Planned]** Not built |

### Merchant couriers **[Implemented, T-DELIVERY-011, ADR-0041]**

Merchant routes need `merchant.portal`, membership and `couriers.manage` (OWNER, MANAGER). A member limited to branches sees and acts only inside them (404), and cannot nominate for all branches (403).

| Method | Path | Notes |
|---|---|---|
| GET | `/merchant/merchants/:merchantId/couriers` | `{courierId, displayName, phone, vehicleType, status, availability, allBranches, storeIds, holdsDelivery, employmentEndedAt}` |
| GET / POST | `/merchant/merchants/:merchantId/couriers/nominations` | POST (recent sign-in): `{phone, phoneCountry?, allBranches, storeIds, vehicleType}` → 201. Same answer whether or not an account uses the number; the phone is masked and no name is shown until the person accepts. 409 `NOMINATION_EXISTS`; 400 `INVALID_BRANCH_SCOPE`; valid for `merchant.courier_nomination.validityDays` (default 7) |
| POST | `/merchant/merchants/:merchantId/couriers/nominations/:id/revoke` | 409 `NOMINATION_STATE_CONFLICT`, `NOMINATION_EXPIRED` |
| POST | `/merchant/merchants/:merchantId/couriers/:courierId/end` | Recent sign-in; `{reason}`. Suspended for good, offline, offers withdrawn, COURIER role revoked; `reinstate` is then refused (409 `COURIER_EMPLOYMENT_ENDED`). 409 `COURIER_HAS_ACTIVE_DELIVERY` |
| GET | `/courier/nominations` | Any signed-in account: nominations for its **verified** phone |
| POST | `/courier/nominations/:id/accept` | Creates an `APPLIED` courier profile of kind `MERCHANT`; Operations approves as usual. 409 `COURIER_APPLICATION_EXISTS` (a live non-rejected profile), `NOMINATION_STATE_CONFLICT`, `NOMINATION_EXPIRED`, `MERCHANT_NOT_ACTIVE`; 403 `PHONE_NOT_VERIFIED` |
| POST | `/courier/nominations/:id/decline` | |

Changes to other routes:
- `/admin/couriers` and the courier directory return `kind`, `employerMerchantId` and `employerName`, and filter by `kind`; the assignable picker lists only couriers of the delivery's leg.
- `/courier/offers/current` and `/courier/deliveries/current` return `paymentMethod` (`CASH` or `ONLINE`; optional in the contract, so that a newer app works with an older API). For `ONLINE` there is nothing to collect, `cashToCollectMinor` is `0` and `collectedMinor` of the handover is ignored.
- `/courier/offers/current` and `/courier/deliveries/current` return `leg` and `employerName`; `payoutMinor` is null on the store leg. Earnings count platform-leg deliveries only.
- `POST /admin/deliveries/:id/platform-leg` (`deliveries.manage`): `{reason, expectedVersion}` moves a `STORE_FIRST_THEN_PLATFORM` delivery still waiting for a store courier to platform couriers; 409 `DELIVERY_NOT_ON_STORE_LEG`, `DELIVERY_VERSION_CONFLICT`. Order and escalation rows carry `mode`, `leg`, `version`.
- Cash differences carry `custody`; `MERCHANT` ones accept only `NO_LEDGER_EFFECT` (422 `CASH_HELD_BY_MERCHANT`, and `RESOLUTION_NOT_ALLOWED` for platform cash). A cash overpayment refund of merchant cash is refused (409 `CASH_HELD_BY_MERCHANT`).
- Pay additions and courier compensation on a store-leg delivery, and a `COURIER_GOODWILL_CREDIT` ledger adjustment naming a merchant courier: 422 `MERCHANT_COURIER_NOT_PAID_BY_PLATFORM`. Recovering an older platform debt from that person stays possible.
- The merchant statement detail adds `feeOwnershipChanges[{orderId, deliveryFeeMinor, currency, reason, changedAt}]` for its cash orders.

### Courier payout rules (admin) **[Implemented, session 24, T-DELIVERY-010, ADR-0016]**

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/courier-payout-rules?marketId` | `policies.read` | Every version of the market's rules |
| GET | `/admin/courier-payout-rules/scopes?marketId` | `policies.read` | The market, its cities and delivery zones by name (for choosing a scope without `geo.manage`) |
| POST | `/admin/courier-payout-rules` | `policies.finance.manage` | `{scope: SERVICE_AREA\|CITY\|MARKET, scopeId, strategy: FIXED\|BASE_PLUS_DISTANCE, baseMinor, perKmMinor? (BASE_PLUS_DISTANCE only), validFrom?, fixture?, note?}` → new version. 404 `PAYOUT_SCOPE_NOT_FOUND`, 422 `PAYOUT_FIXTURE_NOT_ALLOWED` (production). Audited |
| POST | `/admin/courier-payout-rules/:ruleId/retire` | `policies.finance.manage` | Ends the version now (idempotent). 409 `PAYOUT_MARKET_RULE_REQUIRED` when it is the last current market-wide rule of an active market (save a new version instead). Audited |
| GET | `/admin/courier-addition-rules?marketId` | `policies.read` | Every version of the market's courier addition rates, courier rates with `status`, `reason`, `proposedBy`, `decidedBy` |
| POST | `/admin/courier-addition-rules` | `policies.finance.manage`, recent auth | `{kind: WAITING_TIME\|FAILED_DELIVERY\|RETURN_TRIP, scope: COURIER\|SERVICE_AREA\|CITY\|MARKET, scopeId, ...}`. `WAITING_TIME` takes `perMinuteMinor`, `graceMinutes` (0 to 1440) and optional `capMinor`; the others take `fixedMinor` only. Amounts above zero. Next version per (kind, scope); never changes afterwards; `fixture` refused in production. COURIER: `reason` required, no `validFrom`, created PROPOSED; 422 `MERCHANT_COURIER_NOT_PAID_BY_PLATFORM` |
| POST | `/admin/courier-addition-rules/:ruleId/retire` | `policies.finance.manage`, recent auth | Ends the version now (idempotent) |
| POST | `/admin/courier-addition-rules/:ruleId/approve\|reject` | `policies.finance.manage`, recent auth | Courier rates only: `{note?}`; 403 `FOUR_EYES_REQUIRED`; 409 `ADDITION_RULE_ALREADY_DECIDED`, `ADDITION_RULE_SUPERSEDED` (a newer version is approved and not ended; reject instead). An approved rate applies from then, to offers made afterwards |
| GET | `/admin/courier-pay-additions?status&courierId&reversalStatus` | `courier.pay.read` | Newest first, at most 200: calculated additions and manual bonuses and adjustments, each with `reversal` and `reversible` |
| POST | `/admin/deliveries/:deliveryId/courier-pay-additions` | `courier.pay.manage`, recent auth | `{marketId, kind: BONUS\|ADJUSTMENT, amountMinor, reason}`; 422 `DELIVERY_MARKET_MISMATCH` when the delivery is in another market, `NO_COURIER`. Proposed, nothing paid |
| POST | `/admin/courier-pay-additions/:id/approve\|reject` | `courier.pay.manage`, recent auth | `{note?}`; not the proposer (403 `FOUR_EYES_REQUIRED`); 409 `ADDITION_ALREADY_DECIDED`. Approval posts the accrual to the ledger (D-040); rejection posts nothing |
| POST | `/admin/courier-pay-additions/:id/reversals` | `courier.pay.manage`, recent auth | `{reason}`: proposes reversing the whole approved addition; 409 `ADDITION_NOT_APPROVED`, `ADDITION_REVERSAL_EXISTS`, `ADDITION_ALREADY_POSTED`. Approval posts every addition to the ledger (D-040), so only rows from before that and not back-posted can be reversed |
| POST | `/admin/courier-pay-addition-reversals/:id/approve\|reject` | `courier.pay.manage`, recent auth | `{note?}`; not the proposer; 409 `ADDITION_REVERSAL_ALREADY_DECIDED`, `ADDITION_ALREADY_POSTED`. Record only; earnings list the addition as `reversed` and leave it out of the total |

Nobody proposes or decides pay for themselves, or ends their own courier rate (an account can be staff and courier): courier rates, manual additions and reversals answer 403 `OWN_PAY_FORBIDDEN` when the actor is the courier concerned.

Dispatch: without an applicable rule a delivery is not offered and is escalated with `PAYOUT_NOT_CONFIGURED`; manual assignment is refused with 422 `PAYOUT_NOT_CONFIGURED`. Market activation needs a current market rule (readiness key `courierPayout`).

### Courier cash reconciliation (admin) **[Implemented, session 24, T-SETTLEMENT-003, ADR-0017]**

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/couriers/:id/cash` | `courier_cash.read` | Now also `openShortageMinor` and `booksMinor`; held = collected − handed in − declared short; exposure adds unsettled shortages |
| POST | `/admin/couriers/:id/cash/close` | `courier_cash.record` | `{countedMinor, expectedHeldMinor, reason?, paymentIds?}` (the counted amount covers the named orders first, then the oldest; the shortage is linked to the rest): 409 `CASH_CHANGED` when the cash in hand is no longer `expectedHeldMinor`; counted = handover; the rest of what is held = remittance shortage (reason 3–500 chars required, 400 `REASON_REQUIRED`). 422 `HANDOVER_EXCEEDS_HELD_CASH`, `NO_CASH_HELD`. Audited |
| GET | `/admin/cash-discrepancies?marketId&status&courierId` | `courier_cash.read` | Newest first, at most 200, with `courierName` and, for a remittance shortage, the `orders` it concerns |
| GET | `/admin/couriers/{courierId}/cash/handovers/{handoverId}` | `courier_cash.read` | The receipt: number `CR-000123` (permanent, gaps allowed), courier, who received it, orders and amounts, the courier's answer and the review (T-SETTLEMENT-009) |
| GET | `/admin/cash-hand-ins/attention?marketId=` | `courier_cash.read` | Disputed hand-ins (reviewed ones marked) and hand-ins unanswered longer than `courier.cash_remittance` `dueAfterHours` |
| POST | `/admin/cash-hand-ins/{id}/review` | `courier_cash.record`, recent sign-in | `{note}` (3–500). Not who recorded it (403 `FOUR_EYES_REQUIRED`), once (409 `HAND_IN_ALREADY_REVIEWED`), disputed only (422 `HAND_IN_NOT_DISPUTED`). Audited; changes no money: a correction is a ledger adjustment |
| POST | `/admin/cash-discrepancies/:id/propose` | `courier_cash.record` | `{resolution: COURIER_RESPONSIBLE\|WRITE_OFF\|NO_LEDGER_EFFECT, reason}`; platform cash: shortages only, and never `NO_LEDGER_EFFECT`; merchant cash: only `NO_LEDGER_EFFECT` (ADR-0041) (422 `DISCREPANCY_NOT_RESOLVABLE`); 409 `DISCREPANCY_STATE_CONFLICT` |
| POST | `/admin/cash-discrepancies/:id/approve` | `courier_cash.record` | Not the proposer (403 `FOUR_EYES_REQUIRED`); posts the resolution; 422 `DISCREPANCY_NOT_IN_BOOKS` for differences recorded before the books |
| POST | `/admin/cash-discrepancies/:id/reject` | `courier_cash.record` | Not the proposer; back to OPEN; `{reason?}` in the audit log |
| GET | `/admin/cash-answers?marketId&answer&reviewed&cursor&limit` | `courier_cash.read` | **T-PAY-CASH-005.** Customers' cash answers, newest first, paged; `reviewed=false` lists WRONG and NOT_TIP waiting |
| POST | `/admin/cash-answers/:id/review` | `courier_cash.record` | Recent sign-in; `{note}` 3–500; once (409 `CASH_ANSWER_ALREADY_REVIEWED`); 422 `CASH_ANSWER_NEEDS_NO_REVIEW`; audited; no money moves |
| GET | `/admin/couriers/:courierId/own-change` | `courier_cash.read` | Today's declared own change (null for a merchant courier) |
| GET | `/admin/cash-reconciliation?marketId` | `courier_cash.read` | Per courier: held, books, difference, open shortages, oldest cash, overdue (policy `courier.cash_remittance`) |
| GET | `/admin/cash-reconciliation/days?marketId&date` | `courier_cash.read` | Daily records of one local day |

### Compensation for failed deliveries (admin) **[Implemented, session 40, T-DELIVERY-014]**

Mutations need recent authentication. Approval posts the accrual to the ledger in the same transaction (D-040); rejection posts nothing. Nothing is paid out here: payment goes through settlement statements and payouts.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/compensation-candidates` | `compensation.read` | Resolved incidents with a determined responsible party (200) |
| GET | `/admin/compensation-proposals?status` | `compensation.read` | Newest first, at most 200 |
| POST | `/admin/delivery-incidents/:id/compensation-proposals` | `compensation.manage` | `{beneficiary: COURIER|MERCHANT (the merchant organisation), amountMinor, reason}`; 409 `INCIDENT_NOT_RESOLVED`, `COMPENSATION_EXISTS`; 422 `RESPONSIBILITY_UNDETERMINED`, `BENEFICIARY_RESPONSIBLE`, `NO_COURIER` |
| POST | `/admin/compensation-proposals/:id/approve\|reject` | `compensation.manage` | `{note?}`; not the proposer (403 `FOUR_EYES_REQUIRED`); 409 `COMPENSATION_ALREADY_DECIDED` |

### Couriers, dispatch and incidents (admin) **[Implemented, session 13]**

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/couriers?status&cityId`, `/admin/couriers/:id` | `couriers.manage` | Operations, SUPER_ADMIN |
| POST | `/admin/couriers/:id/approve\|reject\|suspend\|reinstate` | `couriers.manage` | `{reason}` (audited); approve grants COURIER, suspend/reject revoke it and end courier-app sessions; 409 `COURIER_STATE_CONFLICT`, `COURIER_HAS_ACTIVE_DELIVERY`. The applicant gets a customer-app notification (`COURIER_APPLICATION_APPROVED`/`_REJECTED`, `COURIER_SUSPENDED`, `COURIER_REINSTATED`), never the reason |
| GET | `/admin/deliveries/escalated?marketId` | `deliveries.manage` | Operations, Support; rows carry `storeName`; longest waiting first, at most 200; optional `marketId` filter (session 24) |
| GET | `/admin/deliveries/:deliveryId/assignable-couriers` | `deliveries.manage` | Couriers the delivery can be assigned to by hand: same market, approved, online, holding nothing; nearest first (no radius), 50. `{courierId, displayName, phone, vehicleType, distanceM?, locationAt?, pendingOffer}` |
| POST | `/admin/deliveries/:deliveryId/assign` | `deliveries.manage` | `{courierId, reason}`: same eligibility as an acceptance (same market, approved, online, no active assignment, exposure); audited. 403 `COURIER_NOT_ELIGIBLE`, 409 `DELIVERY_ALREADY_ASSIGNED`, `COURIER_HAS_ACTIVE_DELIVERY` |
| GET | `/admin/deliveries/:deliveryId/messages` | `deliveries.manage` | T-DELIVERY-015. What customer and courier wrote, for a complaint: `[{id, author, courierId, body, createdAt}]`, all couriers of the delivery, `body` null once erased. Each reading is audited (`delivery.messages_viewed`, with the count only) |
| GET | `/admin/deliveries/handover-pending?marketId` | `deliveries.manage` | **Session 25 (D-025).** Deliveries in progress whose handover still needs the customer's code, locked first (≤200): `{deliveryId, orderId, storeName, courierId, deliveryStatus, state, attemptsLeft, updatedAt}`; never the code |
| POST | `/admin/deliveries/:id/handover-confirmation` | `deliveries.manage` | **Session 25 (D-025).** Support fallback: `{reason}` (3–300 chars, how the customer was verified) → `{state: CONFIRMED, attemptsLeft}`; audited (`delivery.handover_confirmed_by_support`). The courier still records the cash with `delivered`. 409 `HANDOVER_ALREADY_CONFIRMED`, `PIN_NOT_AVAILABLE` |
| GET | `/admin/delivery-incidents?status` | `deliveries.manage` | Rows carry `storeName`, `expectedCashMinor`, `currency`, `currencyExponent` |
| POST | `/admin/delivery-incidents/:id/resolve` | `deliveries.manage` | `{resolution: RETURNED_TO_STORE|DISPOSED|LOST|DELIVERED_LATER_BY_SUPPORT, responsibleParty, note, collectedMinor?, changeReturnedMinor?, disputed?}` (cash fields only for DELIVERED_LATER_BY_SUPPORT, `collectedMinor` required for cash orders); 409 `RETURN_NOT_CONFIRMED`, `INCIDENT_ALREADY_RESOLVED`, `RETURN_ALREADY_CONFIRMED` (delivered later after the branch confirmed the return) |
| GET | `/admin/delivery-incidents/:id/evidence`, `/admin/delivery-incidents/:id/evidence/:evidenceId/url` | `compensation.read` | The incident's files (superseded included) and a short-lived link to one (audited) |
| POST | `/admin/delivery-incidents/:id/evidence`, `/admin/delivery-incidents/:id/evidence/:evidenceId/supersede` | `deliveries.manage` | `{fileId, note?}` (own upload, also after resolution); `{reason}` |
| POST | `/admin/deliveries/:id/reassign` | `deliveries.manage` | Custody transfer after pickup: `{courierId, expectedAssignmentId, reason, evidence}` → the transfer; 409 `DELIVERY_NOT_IN_CUSTODY`, `ASSIGNMENT_NOT_CURRENT`, `SAME_COURIER`, `COURIER_HAS_ACTIVE_DELIVERY`; 403 `COURIER_NOT_ELIGIBLE`; 422 `CASH_EXPOSURE_LIMIT`, `CASH_LIMIT_NOT_CONFIGURED`, `PAYOUT_NOT_CONFIGURED`; audited |
| GET | `/admin/deliveries/:id/custody-transfers` | `deliveries.manage` | Transfers oldest first, with both couriers' names, reason, evidence and the cash still to collect |
| POST | `/merchant/orders/:orderId/confirm-return` | `orders.handle` in the branch | The goods of a failed delivery are back in the store; repeating it keeps the first confirmation |

### Business policies and courier cash (admin) **[Implemented, session 15]** (DC-001, ADR-0012, D-012)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/policies` | `policies.read` | Catalogue: key, family, title, description, scopes, the permission that changes it, field specs (unit, range), default, what a change affects |
| GET | `/admin/policies/subjects/:scope` | `policies.read` | Countries, markets, regions, cities, delivery areas, merchants or branches to pick a scope from (couriers by id). Rows `{id, label, marketId, currency, currencyExponent}`; the last two are filled for `MARKET` only (null otherwise), so a console needs no request per market for currency digits. Scopes and precedence: ADR-0028; a country’s `subjectId` is derived from its code |
| GET | `/admin/policies/:key/scopes/:scope?subjectId` | `policies.read` | `{revision, override, inherited {value, scope, subjectId}, effective, currency, currencyExponent, canEdit}` |
| PUT | `/admin/policies/:key/scopes/:scope?subjectId` | the policy's permission (`policies.operations.manage` or `policies.finance.manage`) | `{value \| null, reason, expectedRevision}`; null removes the override; rollback = an older value. 400 `POLICY_VALUE_INVALID` (details per field), `POLICY_SCOPE_NOT_ALLOWED`, `POLICY_CURRENCY_MISMATCH`, `REASON_REQUIRED`; 404 `POLICY_NOT_FOUND`, `POLICY_SUBJECT_NOT_FOUND`; 409 `POLICY_REVISION_CONFLICT`. Audited. Finance, retention and payment provider (`payments.webhooks`) policies need a recent sign-in |
| GET | `/admin/policies/:key/scopes/:scope/history?subjectId` | `policies.read` | Revisions newest first with the previous value, reason, actor, time; `status` (`CURRENT`, `SUPERSEDED`, `SCHEDULED`, `CANCELLED`, `CANCELLATION`), `effectiveFrom`, `cancelsRevision` |
| POST | `/admin/policies/:key/scopes/:scope/scheduled/:revision/cancel?subjectId` | the policy's permission, recent auth as for PUT | `{reason, expectedRevision}`; cancels a pending scheduled change with a new revision. 404 `POLICY_SCHEDULE_NOT_FOUND`; 409 `POLICY_SCHEDULE_ALREADY_EFFECTIVE`, `POLICY_SCHEDULE_ALREADY_CANCELLED`, `POLICY_REVISION_CONFLICT`. Audited |

**Scheduled changes (T-CONFIG-004):** `PUT` accepts an optional `effectiveFrom` (ISO 8601 with a time zone, in the future) for policies whose catalogue entry has `schedulable: true` (`payment.methods`, `order.minimum`, `courier.cash_limit`, `courier.cash_remittance`, `courier.own_change`). Same permission and recent authentication as an immediate change. Errors: 400 `POLICY_NOT_SCHEDULABLE`, `POLICY_EFFECTIVE_DATE_INVALID`. The scope view lists pending changes in `upcoming`; `revision` counts every row, scheduled and cancellations included.
| GET | `/admin/couriers/:courierId/cash` | `courier_cash.read` | Cash in hand, deliveries in progress, exposure, effective limit and its source, handovers Session 43 (T-WEB-015): also `marketLimitMinor` (market default), `courierLimitMinor` (own override, null when none) and `remainingMinor` (limit − exposure, negative when over, null without a limit). Exposure comes from the same service assignment uses. T-DELIVERY-011: `kind` (`PLATFORM`\|`MERCHANT`) and `employerName` (the merchant of a merchant courier, else null), also in the responses of `handovers` and `close`, so no `couriers.manage` is needed to know whose courier this is |
| POST | `/admin/couriers/:courierId/cash/handovers` | `courier_cash.record` | `{paymentIds (1–200 open orders), amountMinor, allowPartlyCoveredOrder?, note?}` (T-SETTLEMENT-009): the amount is what is still open on those orders (422 `HANDOVER_AMOUNT_MISMATCH`; with the flag it may fall short of part of the newest one, which stays open). 422 `HANDOVER_EXCEEDS_HELD_CASH`, `CASH_ORDER_NOT_ELIGIBLE` (another courier, market, merchant cash, not collected); 409 `CASH_ORDER_ALREADY_COVERED`; 403 `HANDOVER_SELF_RECORD`. The answer is the cash view with `recordedHandInId`; append-only; audited |

Policy keys (session 15): `dispatch.radii`, `dispatch.timing`, `dispatch.escalation`, `order.acceptance`, `checkout.quote`, `customer.cash_orders`, `delivery.unreachable`, `courier.cash_limit`, `merchant.invitation`; `delivery.tracking` (T-MOBILE-004); `customer.cash_value_limit`, `customer.cash_frequency_limit` (T-ORDER-010); `merchant.debt_limit` (D-074). A catalogue field with `optional: true` may be left out of the value. A market without a courier cash limit takes no cash orders: quotes are refused with 422 `PAYMENT_METHOD_UNAVAILABLE` (detail "no courier cash limit is configured for this market"); if the limit is removed after an order was taken, acceptance and manual assignment refuse with 422 `CASH_LIMIT_NOT_CONFIGURED` and the delivery escalates to Operations. History rows carry `createdByName`.

**Sessions (DC-002):** a session's permissions are limited to its application; `GET /me` returns those. A customer-app session of a courier gets 403 on `/courier/*`.

### Orders (admin) **[Implemented, session 26, T-WEB-003, T-ORDER-005, ADR-0019]**

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/orders?status&storeId&marketId&q&cursor` | `orders.read` | Newest first, 50 a page; `q` = the [order number](#order-numbers-t-order-015) (with or without `#`, Arabic-Indic digits accepted), the end of an order id (e.g. `#44CD3D`) or the customer phone (400 `INVALID_SEARCH` otherwise); `nextCursor` (an order id; 400 `INVALID_CURSOR` when unknown). Rows `{id, status, customerStatus, deliveryStatus, storeId, storeName, marketId, paymentMethod, currency, currencyExponent, payableMinor, placedAt, createdAt, orderNumber}`: **no customer contact** |
| GET | `/admin/orders/awaiting-answer` | `orders.read` | **[Implemented, T-ORDER-016]** Orders that wait for their store, overdue reminders first, then the earliest deadline, at most 100: `{items: [{id, orderNumber, storeId, storeName, storePhone, placedAt, secondsToAccept, reminderDue}], storePhoneVisible, truncated}`. `storePhone` is filled only for a caller who also has `merchants.manage` or `support.manage` (else null and `storePhoneVisible: false`, D-121). No customer data |
| GET | `/admin/orders/later-attention` | `orders.read` | **[T-ORDER-011, D-116]** Open later orders that need a person, `{items: [{id, orderNumber, storeId, storeName, storePhone, status, deliveryWindow, issues[]}], storePhoneVisible, truncated}`; `issues`: `UNANSWERED`, `NOT_STARTED`, `NO_COURIER`, `STORE_UNAVAILABLE`. `UNANSWERED` is not raised while the customer decides a change (D-120); the phone follows D-121. `GET /admin/orders` also takes `later=true` |
| GET | `/admin/orders/late` | `orders.read` | **[Implemented, T-ORDER-019]** Open orders past the latest arrival time their customer was shown (D-175), by the database clock, the most late first, at most 100: `{items: [{id, orderNumber, status, storeId, storeName, storePhone, courierName, deliveryStatus, latest, minutesLate}], storePhoneVisible, truncated}`. `courierName` and `deliveryStatus` are null without a courier or a delivery. `storePhone` as on `/admin/orders/awaiting-answer` (D-121). No customer data. `/admin/overview` counts them as `ORDERS_LATE` |
| GET | `/admin/overview` | `orders.read` | **[Implemented, T-WEB-018]** What waits for the caller and how the week goes, numbers only: `{generatedAt, work: [{key, count, urgent?}], markets: [{marketId, code, name, timezone, open, couriersOnline, days: [{date, placed, completed, unsuccessful} × 7, oldest first]}]}`. `work` holds only the kinds whose **deciding** permission the caller has (`REFUND_REQUESTS` needs `refunds.approve`, not `payments.read`) and leaves out what the caller proposed and a colleague must decide. `urgent` counts the late, blocked or high-priority ones. Days are the market's own calendar days, orders counted on the day they were placed. No order, person or amount |
| GET | `/admin/orders/:id` | `orders.read` | The customer `OrderDto` plus `customerId`, `marketId`, `currencyExponent`, `history[]` (with notes), `delivery` (status, courier, escalation, `pinRequired`), `cancellation` (the D-007 record) and the hints `canCancel`, `inventoryChoiceNeeded`. **Audited** (`order.viewed`, D-023) |
| POST | `/admin/orders/:id/cancel` **(I)** | `orders.cancel` | `{reasonCode: CUSTOMER_ASKED_SUPPORT\|STORE_CANNOT_FULFIL\|NO_COURIER_AVAILABLE\|DUPLICATE_ORDER\|SUSPECTED_FRAUD\|OTHER, note (3–1000), inventory: RELEASE\|WRITE_OFF, responsibleParty?, expectedStatus?}` → transition result. Cash orders in AWAITING_PAYMENT…READY: the delivery is cancelled (offers withdrawn, courier released, PIN void), stock released or written off (WRITE_OFF only after acceptance, else 400), cash voided, D-007 record, audit `order.cancelled_by_staff`. 409 `DELIVERY_ALREADY_PICKED_UP`, `ORDER_STATE_CONFLICT`; 422 `ONLINE_CANCELLATION_UNSUPPORTED`  Online orders (S6): captured money is refunded in the same transaction; the record's `paymentConsequence` is `CASH_VOIDED`, `ONLINE_VOIDED`, `ONLINE_REFUND_REQUESTED` or `ONLINE_PENDING_RECONCILIATION`. |
| GET | `/admin/customers/:customerId/cash-block` | `users.read` | No-show review (D-021): `{blocked, noShows, threshold, windowDays, lastLift}` |
| POST | `/admin/customers/:customerId/cash-block/lift` | `customers.cash_block.lift` (Operations) | `{reason}`; audited. 409 `CASH_NOT_BLOCKED`. While blocked, cash order placement returns 422 `CASH_ORDER_REVIEW_REQUIRED` |

### Branding **[Implemented, session 28, T-BRAND-001]**

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/branding?marketId` | public | `{version, name{ar,en}, apps{customer,courier,merchant,admin}{ar,en}, description, colors{primary,secondary,accent}, defaultTheme, assets{logoLight,logoDark,favicon} (URLs or null), support{phone,email}, links{website,terms,privacy,facebook,instagram,x}, companyLegalName}`; only these fields. `ETag` = version, `Cache-Control: public, max-age=60, stale-while-revalidate=600`; `If-None-Match` → 304. A logo that is not a READY public branding file is null |
| GET / PUT | `/admin/policies/platform.branding/scopes/{PLATFORM\|MARKET}` | read `policies.read`; change `branding.manage` | The policy endpoints (ADR-0012). Logo fields must name READY `BRANDING_ASSET` files (400 `POLICY_FILE_INVALID`); colours `#RRGGBB`, links `https://`, phone E.164 |

### Report design **[Implemented, T-SETTLEMENT-010]**

The design of every report is the policy `platform.report_design` (PLATFORM scope; read `policies.read`, change `branding.manage`): logo (the brand's, its own or none) and its place, company details in both languages, header, footer, colour, paper, text size, signatures, and per report a title, a note, the columns and detail lines to leave out, and the orientation. A field that is null is not printed. It never changes a figure.

| Method | Path | Access | Contract |
|---|---|---|---|
| GET | `/admin/report-design/reports` | `branding.manage` | `[{report, title{ar,en}, optional[{key, label{ar,en}, shown}], details, wide}]`: what a design can leave out of each report |
| POST | `/admin/report-design/sample` | `branding.manage` | `{report, language, design}` → the preview below with made-up figures, in a design that need not be saved (400 `POLICY_VALUE_INVALID`). Saves nothing, not audited |
| POST | `/admin/report-design/sample/file` | `branding.manage` | The same with `format` → the file |

### Map providers **[Implemented, session 34, T-GEO-010, ADR-0025]**

| Method | Path | Access | Contract |
|---|---|---|---|
| GET | `/maps/tiles?cityId&marketId&lat&lng` | public | The map of a city, a market or the served city at or near a place (two decimals are enough); the first of these that is given counts, and without any it is the platform's. `{enabled, urlTemplate, styledUrlTemplate, vectorStyleUrl, attribution, cacheTtlSeconds, minZoom, maxZoom, bounds, searchEnabled}`; all null when off; `searchEnabled`: a place search is switched on, so offer a search box; `cacheTtlSeconds` null: do not store; `minZoom`/`maxZoom` (0..22) and `bounds` `{west, south, east, north}` describe the tile source, null = not stated. `urlTemplate` always works as it is (light, Arabic); `styledUrlTemplate` holds `{style}` when there is one image set per style (`light-ar`, `light-en`, `dark-ar`, `dark-en`); `vectorStyleUrl` is a MapLibre style, may hold `{style}`, and its links are relative to it |
| GET | `/maps/search?q&lat&lng&language&limit` | signed in | `{available, places[{lat, lng, label, detail, kind}], attribution}`: places by name or landmark, near ones first when a point is given. `available: false` when no provider is on or it did not answer. A suggestion only: the point the customer confirms on the map is the address |
| GET | `/maps/reverse?lat&lng&language` | signed in | Same shape, the place at a point, to pre-fill the address form |
| GET | `/admin/dispatch-map?marketId` | `deliveries.manage` + `couriers.manage` | Polled: couriers on duty (state `FREE`, `OFFERED`, `BUSY`, last position and time, `stale`) and open deliveries, with the drop-off rounded to about 100 m. At most 500 of each (`truncated`) |
| GET | `/admin/dispatch-map/places?marketId` | same | Service areas (GeoJSON) and branches, to draw under it |
| GET | `/admin/dispatch-map/deliveries/:deliveryId` | same | One delivery with its exact drop-off point and road route. Audited `delivery.map_viewed` |
| GET | `/admin/maps/providers` | `policies.read` | `[{id, name, capabilities}]` |
| GET / PUT | `/admin/policies/maps.providers/scopes/{PLATFORM|MARKET|CITY}` | read `policies.read`; change `maps.manage` | `{tiles, geocoding, reverseGeocoding, routing, travelTime}`, each `{provider, enabled, attribution, cacheTtlSeconds}`; tiles also `urlTemplate` and the optional `vectorStyleUrl`, `design` (`wassel`, `streets`, `delivery`, `mono`; replaces `{design}` in both addresses before a client sees them), `minZoom`, `maxZoom` (min <= max), `bounds` (west < east, south < north). 400 `POLICY_VALUE_INVALID` |

### Files **[Implemented, session 28, T-STORAGE-001, ADR-0022]**

| Method | Path | Permission | Notes |
|---|---|---|---|
| DELETE | `/files/:fileId` | owner | A `STORE_LOGO` or `STORE_COVER` also needs `merchant.portal` and `store.settings` in every branch that shows it, else 404. A `PRODUCT_IMAGE` also needs `merchant.portal` and `catalog.manage` in every branch whose product shows it, else 404 (T-SEC-001, session 45b). |
| POST | `/files/uploads` | per purpose | `{purpose: BRANDING_ASSET\|COURIER_DOCUMENT\|PRODUCT_IMAGE\|STORE_LOGO\|STORE_COVER\|HOME_BANNER\|MERCHANT_DOCUMENT, contentType, sizeBytes, fileName?}` → `{fileId, uploadUrl, method: PUT, headers: {Content-Type}, expiresAt}` (10 min; the exact size is signed). `BRANDING_ASSET` needs `branding.manage` (public; PNG/JPEG/WebP ≤ 2 MiB); `COURIER_DOCUMENT` needs `courier.work` (private, owned by the courier; PNG/JPEG/PDF ≤ 10 MiB); `PRODUCT_IMAGE` needs `merchant.portal` (public; PNG/JPEG/WebP ≤ 5 MiB; attached with `catalog.manage`, session 29). At completion every image is rewritten without identifying metadata (EXIF/GPS, XMP, IPTC, comments, PNG text; the JPEG orientation is kept) and refused above 8192 px a side or 50 MP (422 `FILE_CONTENT_REJECTED`). `HOME_BANNER` needs `banners.manage` (public; PNG/JPEG/WebP ≤ 2 MiB, 4096 px a side; T-CONTENT-001). `MERCHANT_DOCUMENT` needs `merchant.portal` or `merchants.manage` (private; PNG/JPEG/PDF ≤ 10 MiB; session 33): `/files/:id` and DELETE answer 404 for it, even to the uploader. 400 `FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`; 403; 503 `STORAGE_NOT_CONFIGURED` |
| POST | `/files/:id/complete` | uploader | Reads the upload back: size and real type (file signature) must match, then stores it under its final key → `FileDto` READY. 422 `FILE_CONTENT_REJECTED` (file REJECTED, bytes removed); 409 `UPLOAD_MISSING`, `UPLOAD_EXPIRED`, `UPLOAD_NOT_PENDING`; 404 for anyone else |
| GET | `/files/:id` | owner or purpose staff | `FileDto` with `url`: permanent for public files, presigned for 5 min for private ones (`urlExpiresAt`). Operations reading a courier's document is audited (`file.viewed`, D-023); others get 404 |
| DELETE | `/files/:id` | owner (branding: `branding.manage`; banner pictures: `banners.manage`, and not while a banner shows them) | Status DELETED, record kept; audited. The bytes are removed by the worker shortly after (`files.file_deleted`, retried until storage accepts it) |
| GET | `/admin/system/storage` | `audit.read` | `{configured, reachable, detail, publicBucket, privateBucket}`; no keys or addresses |

### Payments

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/orders/:orderId/payment/checkout-session` **[Implemented, T-PAYMENT-001 S1]** | C (own) | ADR-0036. Starts or resumes paying for an ONLINE order at `AWAITING_PAYMENT`; returns `{ redirectUrl, expiresAt, attemptId }`. Requires an `Idempotency-Key` header (8–128 chars); the attempt state machine is the real de-duplication, so a retry returns the same open session and a lost create response is replayed with the same provider key. Errors: 404 `ORDER_NOT_FOUND`; 409 `PAYMENT_NOT_OPEN`, `PAYMENT_WINDOW_CLOSED`, `PAYMENT_IN_PROGRESS`, `PAYMENT_ATTEMPTS_EXHAUSTED`, `PAYMENT_METHOD_UNAVAILABLE`, `PAYMENT_START_REFUSED`, `PAYMENT_START_UNCERTAIN` (safe to retry), `PAYMENT_NEEDS_REVIEW`. The redirect URL is never logged or stored in an idempotency record |
| GET | `/orders/:orderId/payment` **[Implemented, T-PAYMENT-001 S1]** | C (own) | Payment status `{ paymentId, status, currency, amountMinor, capturedMinor, paymentDeadline, attemptsRemaining, attempt }`. Never accepts a success claim and never returns the redirect URL; a live session may queue a rate-limited provider status read |
| POST | `/payments/webhooks/:providerKey/:configId` **[Implemented, T-PAYMENT-003 S3]** | public (signature) | Provider-only, not in the OpenAPI contract. The credential is the provider signature over the exact raw body (header named by the adapter; fake sandbox: `x-fake-signature: t=<unix>,v1=<hmac>`; Stripe, test mode: `stripe-signature` over the raw bytes with the config's write-only `webhookSigningSecret`; unknown Stripe event types are acknowledged with 200 and ignored). Refused with a uniform `400 VALIDATION_FAILED` (nothing stored) for a missing or bad signature, a timestamp outside `payments.webhooks.toleranceSeconds` (60–600), a livemode or environment mismatch, a provider account mismatch or an unparseable event; `404` for an unknown config or a provider key that does not match it; `413` over `PAYMENT_WEBHOOK_MAX_BYTES` (default 256 KiB). Otherwise stores a sanitized allow-list projection, the body sha256 and the outbox event `payment.webhook_received` in one transaction, then answers `200 {data:{received:true}}` (a duplicate event answers the same). Disabled configs are still served (DC-004) |
| GET | `/payments/:paymentId` | C (own) / A | **[Not built]** Customers use `GET /orders/:orderId/payment`; staff use the order detail, cash refund, refund request and payment case routes |
| GET | `/admin/refund-requests` **[Implemented, T-PAYMENT-004 S4]** | A (`payments.read`) | Lists manual refund proposals (`?status=`, `?orderId=`), newest first, [paged](#capped-finance-lists) |
| GET | `/admin/orders/:orderId/refunds` **[Implemented, T-WEB-016]** | A (`payments.read`) | Read only. `{ orderId, currency, refundableMinor, refundableMethod, refunds[] }`; each refund: `id, method (PROVIDER/CASH), status, amountMinor, currency, origin (AUTOMATIC/MANUAL), reasonCode, createdAt, settledAt, supersedesRefundId` (no provider references or payloads). `refundableMinor` is the largest amount a new proposal would accept now, by the proposal's own checks, and `refundableMethod` says which proposal route; both null when nothing can be proposed. Waiting proposals do not lower it. Information only: the proposal checks again under its locks, and a retry of a failed refund is not included. `404 ORDER_NOT_FOUND` |
| POST | `/admin/orders/:orderId/refund-requests` **[Implemented, T-PAYMENT-004 S4]** | A (`refunds.propose`, recent sign-in) | Proposes a manual refund `{ amountMinor (minor units, string), reasonCode, note, attemptId?, supersedesRefundId? }`. Requires `Idempotency-Key`. Only for a COMPLETED or closed order whose own captured payment can still cover the amount; `409 USE_CANCELLATION` while the order is open, `409 REFUND_LIMIT_EXCEEDED` over the refundable amount. A retry of a FAILED refund repeats its amount and books no second liability |
| POST | `/admin/refund-requests/:id/approve` **[Implemented, T-PAYMENT-004 S4]** | A (`refunds.approve`, recent sign-in) | `{ expectedVersion, note?, allocation? }`. A DIFFERENT user from the proposer (by user id, even a super admin: `403 FOUR_EYES_REQUIRED`, also a database CHECK). After completion the approver must state who bears the refund (`allocation`, D-032; `422 ALLOCATION_REQUIRED` / `ALLOCATION_UNBALANCED`; `400 ALLOCATION_DELIVERY_FEE_NOT_PLATFORM` when a store courier delivered an online order and the delivery fee is put in the platform column). Creates the refund in the same transaction; the provider is called afterwards by the worker. Requires `Idempotency-Key` |
| POST | `/admin/refund-requests/:id/reject` **[Implemented, T-PAYMENT-004 S4]** | A (`refunds.approve`, recent sign-in) | `{ expectedVersion, note }`. Requires `Idempotency-Key` |
| POST | `/admin/refund-requests/:id/cancel` **[Implemented, T-PAYMENT-004 S4]** | A (`refunds.propose`; the proposer or a holder of `refunds.approve`, recent sign-in) | `{ expectedVersion }`. Requires `Idempotency-Key` |
| POST | `/admin/orders/:orderId/cash-refund-requests` **[Implemented, T-PAYMENT-004 S7]** | A (`refunds.propose`, recent sign-in) | `{ amountMinor, note, supersedesRefundId? }`, `Idempotency-Key`. Proposes repaying the overpayment a courier kept; decided on the `refund-requests` routes above (no `allocation`; `422 ALLOCATION_NOT_APPLICABLE`). `409` `CASH_REFUND_NOT_ALLOWED`, `CASH_OVERPAYMENT_NOT_IN_BOOKS`, `CASH_OVERPAYMENT_NOT_HANDED_IN`, `REFUND_LIMIT_EXCEEDED`, `REFUND_NOT_SUPERSEDABLE`, `CASH_REFUND_FOR_FAILED_PROVIDER_REFUND_NOT_APPROVED` (D-031). Proposal views now carry `method` (`PROVIDER`/`CASH`) and `attemptId` is null for cash |
| GET | `/admin/cash-refunds` **[Implemented, S7]** | A (`payments.read`) | Cash refunds with their disbursement and the rounded handover amount (`?marketId=`, `?status=`, `?orderId=`), newest first, [paged](#capped-finance-lists) |
| POST | `/admin/refunds/:refundId/disbursement` **[Implemented, S7]** | A (`refunds.disburse`, recent sign-in) | `{ channel: 'CASH_HANDOVER' \| 'BANK_TRANSFER', evidenceFileId }`, `Idempotency-Key`. The evidence is the caller's own READY `REFUND_EVIDENCE` upload (`POST /files/uploads`). `409 DISBURSEMENT_EXISTS`, `422 EVIDENCE_NOT_ATTACHABLE` |
| POST | `/admin/refund-disbursements/:id/confirm` **[Implemented, S7]** | A (`refunds.disburse`, recent sign-in) | `{ expectedVersion }`, `Idempotency-Key`. Never the recorder (`403 FOUR_EYES_REQUIRED`). Refund SUCCEEDED and posted in one transaction. `409 DISBURSEMENT_NOT_OPEN`, `VERSION_CONFLICT` |
| POST | `/admin/refund-disbursements/:id/reject` **[Implemented, S7]** | A (`refunds.disburse`, recent sign-in) | `{ expectedVersion, reason }`, `Idempotency-Key`. Never the recorder. Refund FAILED |
| GET | `/admin/refund-disbursements/:id/evidence` **[Implemented, S7]** | A (`refunds.disburse`) | 5-minute private link; audited |
| GET | `/admin/payment-cases` **[Implemented, T-PAYMENT-005 S5]** | A (`payments.read`) | Reconciliation cases (`?status=`, `?kind=`, `?marketId=`, `?orderId=`), [paged](#capped-finance-lists): newest first seen first; `?sort=queue` lists what is not resolved, oldest first seen first. Kinds include `FEE_NOT_REPORTED`; the provider registry's adapter capabilities include `reportsFee` |
| GET | `/admin/payment-cases/:id` **[Implemented, T-PAYMENT-005 S5]** | A (`payments.read`) | One case with its sanitized evidence and the attempt or refund it is about. No card data, no checkout URL |
| POST | `/admin/payment-cases/:id/recheck` **[Implemented, T-PAYMENT-005 S5]** | A (`payments.reconcile`, recent sign-in) | Asks the provider now and applies only what it says. Returns `{ result, case }`. Also accepts `FEE_NOT_REPORTED` (reads the payment for its processing fee, payment-lifecycle §4.7). `409 CASE_RESOLVED` / `CASE_NOT_CHECKABLE` / `CASE_CHECK_IN_PROGRESS`, `429 CASE_CHECKED_RECENTLY` |
| POST | `/admin/payment-cases/:id/propose-resolution` **[Implemented, T-PAYMENT-005 S5]** | A (`payments.reconcile`, recent sign-in) | `{ resolution: 'PROVIDER_NOT_FOUND', expectedVersion, note }`, the only resolution a person can propose. Requires `Idempotency-Key`. `409 CASE_NOT_ESCALATED` / `CASE_TOO_YOUNG` / `CASE_NOT_ENOUGH_NOT_FOUND_CHECKS` / `NOT_FOUND_NOT_APPLICABLE` / `PROVIDER_OBJECT_FOUND` / `PROVIDER_CHECK_INCONCLUSIVE` |
| POST | `/admin/payment-cases/:id/approve-resolution` **[Implemented, T-PAYMENT-005 S5]** | A (`payments.reconcile`, recent sign-in) | `{ expectedVersion, note? }`. A DIFFERENT user from the proposer (`403 FOUR_EYES_REQUIRED`, also a database CHECK). Checks the provider again first. Requires `Idempotency-Key` |
| POST | `/admin/payment-cases/:id/reject-resolution` **[Implemented, T-PAYMENT-005 S5]** | A (`payments.reconcile`, recent sign-in) | `{ expectedVersion, note }`, by a user other than the proposer. Requires `Idempotency-Key` |

#### Capped finance lists

`/admin/refund-requests`, `/admin/cash-refunds` and `/admin/payment-cases` answer `data` as a plain array, as before paging, and put `meta.nextCursor` beside it (ADR-0004 §9). `?limit=` 1–200 (default 200), `?cursor=` the last `nextCursor`; an unknown cursor is `400 INVALID_CURSOR`. The order (time, then id) is over values that never change, so a status change between two pages repeats and skips nothing.

### Admin (role and permission scoped)

Where the admin routes are indexed:

- **Directory:** `/admin/merchants`, `/admin/stores/:storeId/…`, `/admin/couriers`, `/admin/directory/couriers`, `/admin/directory/customers`, `/admin/users/:userId` (roles, suspension), `/admin/staff`
- **Configuration:** `/admin/geo/*`, `/admin/pricing/*`, `/admin/policies/*`
- **Operations:** `/admin/orders` (search, detail, cancel; there is no status override), `/admin/deliveries/*`, `/admin/delivery-incidents`, `/admin/failed-jobs`
- **Finance:** `/admin/cash-discrepancies`, `/admin/cash-reconciliation`, `/admin/refund-requests`, `/admin/cash-refunds`, `/admin/payment-cases`, `/admin/payment-providers`, `/admin/settlements/*` ([statements](#settlement-statements-t-settlement-004-r4-r5), [payouts and collections](#payouts-destinations-and-collections-t-settlement-004-r6)), `/admin/accounting/*`, `/admin/ledger/adjustments`
- **Audit and support:** `/admin/audit-logs` (read-only), `/admin/support/tickets`

**[Not built]** (in plan §11.3): a payment list (`/admin/payments`) and `POST /payments/:paymentId/refunds` (refunds are proposed per order instead). The plan's `payment-intents` route is `POST /orders/:orderId/payment/checkout-session`.

## Orders for a later time (T-ORDER-011)

Rules: [proposal](scheduled-orders-proposal.md), D-100 to D-116. **Off by default**: a market needs the policy `order.scheduled` with `enabled: true` (`/admin/policies`), the kind of store must be allowed in that market, and the store must switch it on. Stores that count stock never offer it (D-106).

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/merchant/stores/:storeId/later-orders` | `merchant.view` | `{allowed, enabled, minNoticeMinutes, ordersPerWindow, market: {minNoticeMinutes, ordersPerWindow, daysAhead, windowMinutes}, unavailableReason}`; `unavailableReason`: `OFF_IN_MARKET`, `STORE_TYPE_NOT_ALLOWED`, `STOCK_COUNTED`, `SWITCHED_OFF`, `STORE_NOT_ACTIVE` or null |
| PUT | `/merchant/stores/:storeId/later-orders` | `store.settings` (owner, manager) | `{enabled?, minNoticeMinutes? (1–1440 \| null), ordersPerWindow? (1–500 \| null)}`; 422 `LATER_ORDERS_NOT_ALLOWED` unless only switching off; audited `merchant.store_later_orders_changed` |
| GET | `/admin/stores/:storeId/later-orders` | `merchants.manage` | The same view |

**Choosing a time.** `GET /checkout/windows?storeId` returns `{offered, windows: [{startsAt, endsAt, timeZone, localDate, localStart, localEnd, cancellationDeadline}]}`; show the local fields, send back `startsAt`. `POST /checkout/quote` takes `windowStartsAt`; the quote returns `deliveryWindow` and `cancellationDeadline`, and `POST /orders` with that quote places the order for that window (no new field). Refusals (422): `LATER_ORDERS_UNAVAILABLE`, `DELIVERY_WINDOW_UNAVAILABLE`, `DELIVERY_WINDOW_FULL`, `CASH_LATER_ORDER_NOT_ELIGIBLE` (D-111), `LATER_ORDER_LIMIT` (D-112), `PAYMENT_METHOD_UNAVAILABLE` (ONLINE, D-113), plus the cash limits. A later order may be quoted while the store is closed or busy.

**Order reads.** Customer and staff order: `deliveryWindow` (null for an order for now), `cancellationDeadline`, `customerCanCancel`; the customer's list and the receipt carry `deliveryWindow`. `customerStatus` is `SCHEDULED` only for an accepted later order. Merchant list, detail and waiting list: `deliveryWindow`, `startBy` (and `cancellationDeadline` on list and detail). The merchant list always includes every open later order. Courier offer and current delivery: `deliveryWindow`.

**Actions.** `POST /orders/:id/cancel` also works on an accepted later order until `cancellationDeadline` (409 `CANCELLATION_DEADLINE_PASSED` after it; 409 `DELIVERY_ALREADY_PICKED_UP`); once preparing it is 403 `ORDER_ACTION_NOT_ALLOWED`. `start-preparing` answers 409 `PREPARATION_TOO_EARLY` (`details`: `cancellationDeadline`) before the deadline.

**Notifications (customer).** `ORDER_SCHEDULED_ACCEPTED` replaces `ORDER_ACCEPTED` for a later order; `ORDER_MAY_BE_LATE` when the courier search of a later order is escalated.

**Notifications (store).** `ORDER_CANCELLED_BY_CUSTOMER` (app `MERCHANT_WEB`, `data: {orderId, storeId}`) to each member who handles the branch's orders, when a customer cancels an accepted later order (D-134), and `ORDER_CANCELLED_BY_SUPPORT` when staff cancel one before pickup, also while it is being prepared (D-140). Written by the worker from `order.cancelled`; no push, SMS or email.

## Store debt limit (D-074)

A store with its own couriers keeps their cash and owes the platform the commission. `merchant.debt_limit` (scopes `MARKET`, `MERCHANT`; `policies.finance.manage`; fields `limit`, `warnAtPercent` 1–100, default 80) caps that debt. There is no default limit: without one nothing is refused.

- **Debt:** `merchant_receivable` minus `merchant_payable` of the merchant in its market's books, never below zero. Commission of deliveries still in progress is not included.
- **At or above the limit:** a `STORE_ONLY` branch takes no new order: `POST /checkout/quote` and `POST /orders` answer 422 `STORE_NOT_TAKING_ORDERS` (no details). A `STORE_FIRST_THEN_PLATFORM` branch keeps taking orders, and dispatch moves the delivery to platform couriers at once (leg change reason `STORE_DEBT_LIMIT`); without a `courier.cash_limit` in the market it is refused like `STORE_ONLY`. `PLATFORM_ONLY` is not affected. Orders already placed are not changed.
- **Soft limit:** nothing is locked, so two orders at once may both pass just below it.

| Method | Path | Who | Result |
|---|---|---|---|
| GET | `/admin/store-debts?marketId` | `settlements.read` | `{currency, exponent, marketLimitMinor, total, items[]}`: stores owing something, largest first, at most 100 of `total`; each `{merchantId, name, debtMinor, limitMinor, limitScope, state, usesOwnCouriers}` |
| GET | `/admin/merchants/:merchantId/account` | `merchants.manage` | Debt, limit, its source (`limitScope`), `state` (`NO_LIMIT`, `OK`, `WARNING`, `OVER`) and `usesOwnCouriers` |
| GET | `/merchant/merchants/:merchantId/account` | Any member | `{orderingLimited, usesOwnCouriers, account}`; `account` (amounts) only with `settlements.view`, otherwise null |

## Offers and promo codes (T-PROMO-001, ADR-0048)

A customer sees a discount's name and amount, never who pays for it. Staff order detail adds `discountFunding`; the merchant order detail shows `merchantDiscountMinor` and `platformDiscountMinor`.

Code refusals on `POST /checkout/quote` (422, `details[0].field = promoCode`): `PROMO_CODE_UNKNOWN` (also a draft, not yet started or another market's code), `PROMO_CODE_ENDED` (paused, ended or expired), `PROMO_CODE_EXHAUSTED`, `PROMO_CODE_NOT_APPLICABLE`, `PROMO_CODE_ALREADY_USED`, `PROMO_CODE_STORE_COURIER` (D-074b: platform codes do not work at a store that uses its own couriers; also at `POST /orders` when the store changed since the quote). A code worth no more than the store's offer is not an error: `promoNotice = PROMO_STORE_OFFER_BETTER`. Between quote and order a stopped or exhausted promotion gives 409 `QUOTE_CHANGED`. The general rate limits apply.

Store offers need the branch capability `offers.manage` (owners and managers; STAFF 403; another merchant 404):

| Method | Path | Notes |
|---|---|---|
| GET | `/merchant/stores/:storeId/offers` | Newest first, paged |
| POST | `/merchant/stores/:storeId/offers` | Draft: `{name, nameAr?, discountType, rateBps?, maxDiscountMinor?, amountMinor?, productIds?, minItemsMinor?, firstOrderOnly?, startsAt, endsAt, budgetMinor?, perCustomerLimit?}` |
| GET | `/merchant/stores/:storeId/offers/:offerId` | With `reservedMinor` and `spentMinor` |
| POST | `/merchant/stores/:storeId/offers/:offerId/activate` | `{expectedVersion}`; the terms are fixed from here |
| POST | `/merchant/stores/:storeId/offers/:offerId/pause` | `{expectedVersion}` |
| POST | `/merchant/stores/:storeId/offers/:offerId/resume` | `{expectedVersion}` |
| POST | `/merchant/stores/:storeId/offers/:offerId/end` | `{expectedVersion}` |
| POST | `/merchant/stores/:storeId/offers/:offerId/budget` | `{expectedVersion, budgetMinor}`; raise only |

Platform codes:

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/promo-codes` | `promotions.read` | `?marketId&status`, paged |
| POST | `/admin/promo-codes` | `promotions.manage` | Draft with code, market, budget, end and per-customer limit; 409 `PROMO_CODE_IN_USE` |
| GET | `/admin/promo-codes/:codeId` | `promotions.read` | Adds `ownCourierStores` (chosen stores where the code cannot work, D-074b) and `stores`: the 20 stores with the largest amounts, each `{storeId, storeName, uses, reservedMinor, spentMinor}` |
| POST | `/admin/promo-codes/:codeId/activate` | `promotions.approve` | Step-up, `{expectedVersion, reason}`; 403 `FOUR_EYES_REQUIRED` above the own-approval budget |
| POST | `/admin/promo-codes/:codeId/resume` | `promotions.approve` | As activate |
| POST | `/admin/promo-codes/:codeId/budget` | `promotions.approve` | As activate, with `budgetMinor`; only up to the own-approval budget |
| POST | `/admin/promo-codes/:codeId/pause` | `promotions.manage` | `{expectedVersion, reason}` |
| POST | `/admin/promo-codes/:codeId/end` | `promotions.manage` | `{expectedVersion, reason}` |

Store offers for staff (they can only stop one):

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/store-offers` | `promotions.read` | `?marketId&storeId&status`, paged; each row adds `storeName` |
| POST | `/admin/store-offers/:offerId/pause` | `promotions.manage` | `{expectedVersion, reason}`; the store cannot resume it (also takes over the store's own pause) |
| POST | `/admin/store-offers/:offerId/release` | `promotions.manage` | Same body; lifts the staff pause, the offer stays paused |
| POST | `/admin/store-offers/:offerId/end` | `promotions.manage` | Same body |

Public: `GET /stores/:storeId/offers` answers `[{id, name, nameAr}]` of the running offers of a visible branch (404 otherwise), without money, funding or codes; first-order offers and offers with no budget left are not listed.

A pending amendment on `GET /orders/:orderId` adds `proposedDiscountMinor`. Each order item carries `orderItemId`, the id the refund view's suggested shares name.

Management errors: 404 `PROMOTION_NOT_FOUND`; 409 `VERSION_CONFLICT`, `PROMOTION_STATE_CONFLICT`; 400 `PROMOTION_INVALID`, `PROMOTION_PRODUCTS_INVALID`, `PROMOTION_STORES_INVALID`; 422 `PROMOTION_LIMITS_NOT_CONFIGURED`, `PROMOTION_OVER_LIMIT`, `PROMOTION_BUDGET_NOT_RAISED`, `PROMOTION_RAISE_NEEDS_NEW_CODE` (a code's budget raised above the own-approval amount, in any state), `PROMOTION_STORE_LIMIT` (30 unfinished offers on the branch); 409 `PROMOTION_PAUSED_BY_STAFF` (merchant resume). A draft cannot be edited: end it and make another. Every write is audited.

## Order numbers (T-ORDER-015)

Every order has a unique 8-digit number, assigned by the database when it is placed and never changed ([ADR-0050](adr/0050-order-numbers.md)). Responses carry it as `orderNumber` (a string without `#`) wherever they show an order: customer, merchant, courier and staff order views and lists, deliveries, cash hand-ins and cash answers, compensation and pay additions, incidents, refunds, payment cases, reviews, support tickets and settlement lines (null where a record is not about an order). The statement lines CSV has an `order_number` column after `order_id`. Notification `data` includes `orderNumber` next to `orderId`, also for notifications stored before this existed, and the `{{orderRef}}` template variable is that number.

It is a reference, not a secret: it grants nothing and no route takes it in place of the id. It is not a tax invoice number.

## Order receipt (T-ORDER-014)

`GET /orders/:orderId/receipt` (customer, own) and `GET /merchant/orders/:orderId/receipt`, for `COMPLETED` orders only. It is built from the order's own records (line snapshots, latest revision, payment, refunds), never from the current catalogue. It is **not a tax invoice**.

- `number` (`#` and the [order number](#order-numbers-t-order-015)), `orderedAt`/`deliveredAt` with `...Local` strings (`YYYY-MM-DD HH:mm`) in `timeZone`, the time zone of the branch's city.
- `seller {storeName, storeNameAr, merchantName, merchantNameAr}` as recorded when the order was placed; `deliveredBy` `WASSEL` or `STORE`, from the delivery leg that delivered.
- `items` (only what was supplied), `discount {label, labelAr, amountMinor}`, `totals` (`itemsSubtotal - discount + deliveryFee + serviceFee + tax + cashRounding = payable`), `payment {method, paidMinor}` (what the courier recorded, or what was captured), `refunds [{amountMinor, refundedAtLocal}]` (succeeded only; a confirmed cash handover shows the amount handed over), `support {phone, email}` from the market's branding, or null.
- Never: commission, store share, courier pay or identity, who funded the discount, ids, address or contact data.

**As a PDF:** `GET /orders/:orderId/receipt/file?language&inline` (customer, own) and `GET /merchant/orders/:orderId/receipt/file?language&inline` (`orders.handle` in the order's branch), with the same refusals. `language` is `ar` (default) or `en`; `inline=true` opens it in the browser instead of saving it as `wassel-receipt-<number>.pdf`. It has the logo, colours and company details of policies `platform.branding` and `platform.report_design`, and never the header, footer, signatures or "printed by" line of staff reports.

Related: `POST /checkout/quote` and `GET /checkout/quotes/:quoteId` carry `storeName`, `storeNameAr` and `deliveryProvider`; the customer's order carries `seller` and `deliveryProvider` (`WASSEL`, `STORE`, `STORE_OR_WASSEL`).

## Favourite stores and order again (T-MOBILE-011)

All routes need `orders.own` and act only on the signed-in customer.

| Method and path | Behaviour |
|---|---|
| `GET /me/favourite-stores?lat&lng&marketId` | The favourites that `GET /stores` would show at the point, as the same cards (with `opensNext`), open first, then nearest, then id. Closed stores stay; a hidden store, or one that does not deliver to the point, is left out until it does. 409 `MARKET_AMBIGUOUS` as there |
| `GET /me/favourite-stores/ids` | `{storeIds}`: every marked store, newest first, wherever the customer is |
| `PUT /me/favourite-stores/:storeId` | `{status: "ok"}`. Repeating does nothing. 404 `STORE_NOT_FOUND` for a store that is not shown to customers and not marked yet; 422 `FAVOURITES_FULL` at 100 |
| `DELETE /me/favourite-stores/:storeId` | `{status: "ok"}`, also when it was not marked |

`POST /orders/:orderId/reorder` with `{replaceCart?}` answers 200 `{storeId, currency, filled, changes, priceChanges, cart}`:

- The order must be the customer's (else 404 `ORDER_NOT_FOUND`) and finished: `COMPLETED`, `CANCELLED`, `REJECTED`, `EXPIRED` or `FULFILLMENT_FAILED` (else 422 `ORDER_STILL_OPEN`). Its store must be shown to customers (404 `STORE_NOT_FOUND`). A closed or busy store, or one that does not deliver to the address, is refused at the quote, as for any cart.
- Lines and quantities are those of the latest revision. Each is checked by the catalog's cart and quote validation. Prices and options are today's; nothing is reserved.
- `changes`: `{productName, productNameAr, variantName, reason, orderedQuantity, addedQuantity}` for each line left out (`addedQuantity: 0`) or reduced. `reason`: `REMOVED` (no longer on the menu), `UNAVAILABLE` (hidden or sold out, also a sold-out size or choice), `OPTION_GONE` (the size or choice no longer exists), `OPTIONS_CHANGED` (the product's choice rules changed), `PRESCRIPTION`, `STOCK` (tracked branches: reduced to, or left out for, the stock there is). A line that cannot be bought as it was is left out whole; no choice is dropped or swapped.
- `priceChanges`: `{productName, productNameAr, variantName, oldUnitPriceMinor, newUnitPriceMinor}` for added lines whose price of one unit with its options differs. Offers, fees and minimum order are the quote's.
- The cart is replaced, never merged. When it holds anything else: 409 `CART_NOT_EMPTY` (same store) or `CART_STORE_MISMATCH` (another store, `details[0].issue` its id) unless `replaceCart: true`. A cart that already holds exactly the result is left alone, so a repeated request is harmless.
- `filled: false` (nothing can be bought): the cart is not touched.

## Support tickets and audit log (T-SUPPORT-001, T-WEB-009)

[ADR-0040](adr/0040-support-tickets.md). A ticket changes no order, payment, delivery or role.

**Requester** (`support.own`: CUSTOMER_APP, COURIER_APP, MERCHANT_WEB sessions). A ticket belongs to the account **and** the application; anything else is 404 `SUPPORT_TICKET_NOT_FOUND`.

| Method | Path | Notes |
|---|---|---|
| POST | `/support/tickets` | `Idempotency-Key`. `{category, subject (3–140), body (1–4000), orderId?}`; 201. 404 `ORDER_NOT_FOUND` for an order that is not theirs, 422 `SUPPORT_TOO_MANY_OPEN_TICKETS` |
| GET | `/support/tickets` | Own, newest first; `cursor`, `limit` (≤ 50) |
| GET | `/support/tickets/:id` | Public messages only, authored `YOU` or `SUPPORT`; `canReply` |
| POST | `/support/tickets/:id/messages` | `Idempotency-Key`. `{body}`; 201. 409 `SUPPORT_TICKET_CLOSED`, `SUPPORT_TICKET_REOPEN_EXPIRED` |

**Staff** (`support.read`: SUPPORT, OPS_ADMIN, FINANCE, SUPER_ADMIN; `support.manage`: the same without FINANCE).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/support/tickets` | `support.read` | `status, category, priority, assignee (id, me, none), orderId, requesterId, number, sort, cursor, limit (≤ 100)`. `sort=newest` (default): latest opened first. `sort=queue`: URGENT first, then the longest without a message the requester can see |
| GET | `/admin/support/tickets/:id` | `support.read` | All messages and history, display names only; `nextStatuses`, `version` |
| POST | `/admin/support/tickets` | `support.manage` | `Idempotency-Key`. `{category, subject, body, priority?, visibility? (default INTERNAL), orderId?, requesterId?, requesterApp?}`. 422 `SUPPORT_NO_REQUESTER`, `SUPPORT_REQUESTER_NOT_ELIGIBLE`, `SUPPORT_REQUESTER_NOT_ON_ORDER` |
| POST | `/admin/support/tickets/:id/messages` | `support.manage` | `Idempotency-Key`. `{body, visibility: PUBLIC \| INTERNAL}`; PUBLIC notifies the requester; 409 on a closed ticket, 422 without a requester |
| POST | `/admin/support/tickets/:id/assign` | `support.manage` | `{assigneeId \| null, expectedVersion}`; the assignee is active staff with `support.manage`, else 422 `SUPPORT_ASSIGNEE_NOT_ELIGIBLE` |
| POST | `/admin/support/tickets/:id/priority` | `support.manage` | `{priority, reason?, expectedVersion}` |
| POST | `/admin/support/tickets/:id/status` | `support.manage` | `{status, expectedVersion, reason? (required to reopen), resolutionNote? (required to resolve)}`; 409 `SUPPORT_TICKET_CHANGED`, `SUPPORT_TICKET_TRANSITION_NOT_ALLOWED`, `SUPPORT_TICKET_CLOSED` |

**Audit log** (`audit.read`: OPS_ADMIN, FINANCE, SUPER_ADMIN). `GET /admin/audit-logs`: `actorId, action` (exact, or a prefix ending in `.`), `resourceType, resourceId, requestId, from, to, cursor, limit` (≤ 100). Newest first, keyset on `(occurred_at, id)`; `{items, nextCursor, from}`. Without `from`: the 7 days before `to` or now, unless `resourceId` or `requestId` is given (`from: null`). Sensitive metadata keys come back as `[REDACTED]`. There is no write route and no export. `GET /admin/audit-logs/terms`: `{actions[], resourceTypes[]}` used by the latest 20,000 entries, for the filters.

## Hold on outgoing money (T-PAYMENT-008)

[ADR-0043](adr/0043-outgoing-money-hold.md). Refund and payout calls to providers only. Every write needs a recent sign-in and an `Idempotency-Key`, is audited, and answers with the state.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/outgoing-money` | `payments.outgoing.hold` | `held`, `causes` (`DATABASE_IDENTITY_UNCONFIRMED`, `DATABASE_IDENTITY_CHANGED`, `MANUAL_HOLD`, `STATE_UNDETERMINABLE`), short database fingerprints, `refundsWaiting`, `payoutsWaiting`, `activeHolds`, `pendingProposal`, `holds`, `proposals` (newest 50) |
| POST | `/admin/outgoing-money/holds` | `payments.outgoing.hold` | `{reason}` (3–500). One person. Cancels a pending release. 409 `OUTGOING_HOLD_ALREADY_ACTIVE` |
| POST | `/admin/outgoing-money/release-proposals` | `payments.outgoing.release` | `{evidence}` (20–2000). 409 `OUTGOING_NOT_HELD`, `OUTGOING_RELEASE_PENDING`, `OUTGOING_STATE_UNDETERMINABLE` |
| POST | `/admin/outgoing-money/release-proposals/approve` | `payments.outgoing.release` | `{proposalId}`. Never the proposer (403 `FOUR_EYES_REQUIRED`). 409 `OUTGOING_IDENTITY_CHANGED`, `OUTGOING_NO_PENDING_RELEASE` |
| POST | `/admin/outgoing-money/release-proposals/reject` | `payments.outgoing.release` | `{proposalId, note}` (3–500). Never the proposer |

## Reviews (T-REVIEW-001)

[ADR-0042](adr/0042-reviews.md). A review changes no order, payment, pay, ranking or dispatch. A rating is `{average, count} | null`; `average` is a one-decimal string (`"4.3"`), null below the market's minimum or where reviews are off.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/orders/:orderId/review` | `orders.own` | `{canReview, canEdit, canRateCourier, reason, reviewUntil, review}`; 404 for another customer's order |
| PUT | `/orders/:orderId/review` | `orders.own` | `Idempotency-Key`. `{storeRating 1–5, courierRating? 1–5, comment? ≤ 1000}`; creates or edits (full replace). 422 `REVIEW_ORDER_NOT_COMPLETED`, `REVIEW_ORDER_NOT_DELIVERED`, `REVIEW_WINDOW_CLOSED`, `REVIEW_EDIT_WINDOW_CLOSED`, `REVIEW_HIDDEN`, `REVIEW_NO_COURIER`, `REVIEWS_DISABLED` |
| GET | `/orders/:orderId` | `orders.own` | Now includes `review: {canReview, reviewed}` |
| GET | `/stores`, `/stores/:storeId` | public | Each store carries `rating` (one lookup for the list), and `logoUrl` and `coverUrl` (public picture, or null when none or deleted; T-MERCHANT-008) |
| GET | `/stores/:storeId/reviews` | public | `{rating, comments: [{comment, date}]}`; comments empty unless the policy shows them; never an author |
| GET | `/merchant/stores/:storeId/reviews` | `reviews.view` (branch scope) | `cursor`, `limit` (≤ 50). `{items: [{id, orderId, storeRating, comment, createdAt, updatedAt, edited}], nextCursor, rating}`; hidden reviews excluded |
| GET | `/admin/reviews` | `reviews.read` | `storeId, marketId, rating, hidden, cursor, limit (≤ 50)`; newest first, with courier rating, names and moderation state |
| POST | `/admin/reviews/:id/hide`, `/admin/reviews/:id/restore` | `reviews.moderate` | `{reason}` (3–500), audited; 404 `REVIEW_NOT_FOUND`, 409 `REVIEW_ALREADY_HIDDEN` / `REVIEW_NOT_HIDDEN` |

### Store sales (T-MERCHANT-011) [Implemented]

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/merchant/stores/:storeId/sales` | `sales.view` (branch scope; owners and managers, STAFF 403) | `days` = 1, 7, 30 or 90 calendar days of the branch, today included; anything else is 400. `{days, timezone, currency, current, previous, byDay[], byHour[24], products[≤ 10], rejections[]}` |

- An order belongs to the day it was **placed**; `placed` = `delivered` + `rejected` + `unanswered` + `cancelled` + `notDelivered` + `open`. Unpaid online orders do not count.
- `salesMinor`: goods of delivered orders after the last revision and the store's own offers. A platform code does not lower it. Delivery fees, commission and later refunds are not in it: a business figure, never a statement.
- `previous` has as many days and stops at the same time of day.
- `rejections` holds only the store's own reasons. Why others cancelled is not told, and no answer carries customer data.

## Insights for staff (T-WEB-020) [Implemented]

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/admin/insights/sales` | `insights.read` | `marketId`, then `days` (1 to 92, up to today) or `from` and `to` (dates, both included), `cityId?, storeId?`. `{from, to, days, timezone, currency, current, previous, byDay[], byHour[24], products[≤ 10], bestStores[≤ 10], lostStores[≤ 10], closures[], customers}` |
| GET | `/admin/insights/delivery` | `insights.read` | Same query. `{current, previous, courierCount, couriers[≤ 50]}`: outcomes, offers, and how long each part took (median and ninth decile, seconds) |
| GET | `/admin/insights/document` | `insights.read` | Same query and `language`. Both answers as one report, for the preview |
| GET | `/admin/insights/document/file` | `insights.read` | Same query, `language` and `format` = xlsx, docx or pdf. Audited as `insights.report_exported` |
| GET | `/admin/choices/cities` | `policies.read` | `q?, marketId?, id?`. The cities to choose from, all in one page |

- What an order and a sale are: [store sales](#store-sales-t-merchant-011-implemented), from the same queries, so staff and stores see the same figures.
- Days follow the clock of the city, or the one most cities of the market use. Both `days` and dates, neither, or only one date: 400 `INSIGHTS_PERIOD_INVALID`. `to` is today or earlier (400 `INSIGHTS_PERIOD_INVALID`), at most 92 days (400 `INSIGHTS_PERIOD_TOO_LONG`). A city or branch of another market is 404.
- `closures` gives every reason, staff reasons included. `lostStores`: orders the store rejected or did not answer.
- `customers.new`: the first order **in the selection** falls in the period; `repeat`: more than one order in it. Customers are counted, never named.
- A delivery counts from when the store accepted the order. `doorToDoor` runs from placing, by the day of placing, without orders for a later time.
- A courier's `rating` is absent unless the caller also has `reviews.read`.

## Admin directories (T-WEB-006, ADR-0030)

Read-only. Pages of 25, newest account first; `cursor` = the last `nextCursor` (a page may be short while it is set). `q`: a name, an email (customers), or at least the last 4 digits of a phone; shorter is 400 `INVALID_SEARCH`. Boolean filters take `true`/`false`.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/directory/couriers` | `deliveries.manage` + `courier_cash.read` | `q, marketId, cityId, status, online, suspended, cashOverLimit, cursor`; phone masked |
| GET | `/admin/directory/couriers/options` | same | Markets and cities for the filters |
| GET | `/admin/directory/couriers/:courierId` | same | Phone, current and 10 recent deliveries, 10 incidents; audited `courier.profile_viewed`. Cash comes from `/admin/couriers/:courierId/cash` |
| GET | `/admin/directory/customers` | `users.read` | `q, marketId, phoneVerified, cashBlocked, suspended, cursor`; phone and email masked, no address |
| GET | `/admin/directory/customers/options` | `users.read` | Markets |
| GET | `/admin/directory/customers/:customerId` | `users.read` + `orders.read` | 10 recent orders, saved addresses, block lifts; audited `customer.profile_viewed`. Contacts and no-show count come from `/admin/users/:userId` and `.../cash-block` |

## Messaging providers (ADR-0026)

`communications.manage`: `GET /admin/communications`, `POST /admin/communications/providers`, `PATCH /admin/communications/providers/{id}`, `PUT /admin/communications/routes` (replaces one chain), `POST /admin/communications/operators`, `DELETE /admin/communications/operators/{id}` and `POST /admin/communications/test-send`. All changes and the test send need step-up (403 `RECENT_AUTH_REQUIRED`, ADR-0027). Credentials are write-only and replaced as a whole: a set without exactly the adapter's fields is `INVALID_CREDENTIALS`, and a full set works even when the saved ones cannot be read. An adapter may also name optional fields (receipt secrets); a set may include them.

`GET /admin/communications` also gives, per provider, `health.delivered`, `health.deliveryFailed` and `health.noReceipt` (all of the accepted), `cost` (`amounts` per currency as exact decimal strings, and `unpriced`; `currency` null when the provider names none) and `receiptUrl` (null without receipts). A route on channel `SMS` is the phone chain and may hold SMS and WhatsApp providers. It must start with a provider that can send SMS, so every WhatsApp-only one comes after it (D-065): otherwise `PUT /routes` answers 400 `SMS_FIRST_REQUIRED` and changes nothing. An empty chain is allowed; chains stored earlier are not touched.

**Delivery receipts** (provider only, not in the OpenAPI contract): `POST /communications/receipts/{providerId}` (public, the provider's signature is the credential: Twilio `X-Twilio-Signature`, Vonage `sig`, httpSMS bearer token, WhatsApp `X-Hub-Signature-256`) answers 200 with an empty text body; `GET` on the same path echoes `hub.challenge` for Meta's check. Every refusal is the same 401 `UNAUTHENTICATED`; over 256 KB is 413. The general per-IP rate limit applies.

- A chain's scope is at most one of `country`, `marketId`, `operatorId`; none is the default chain. Email has only a default chain (`ONE_SCOPE_ONLY`, `SCOPE_NOT_APPLICABLE`, 400).
- Operators are `{country, code, prefixes}`; prefixes are the first digits of the national number (`OPERATOR_CODE_TAKEN`, `PREFIX_TAKEN`, 409). Deleting one deletes its chain.
- The overview returns each provider's `health` over `healthWindowHours` (24): counts by outcome, median and 95th percentile latency, last error class.
- Test send takes `{providerId, phone}` and returns `{outcome, errorClass, latencyMs}`; 5 per hour per administrator and 20 per hour per provider (429 `TEST_SEND_LIMIT`).

## Data retention (admin, T-OPS-006)

Effective periods, dry runs, runs and legal holds. Behaviour: [retention](retention.md).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/retention` | `retention.read` | Effective periods and whether purging is allowed |
| POST | `/admin/retention/dry-runs` | `retention.read` | Counts only; deletes nothing |
| GET | `/admin/retention/runs` | `retention.read` | Newest first |
| GET | `/admin/retention/holds` | `retention.read` | Active first |
| POST | `/admin/retention/holds` | `retention.manage` | Place a legal hold |
| POST | `/admin/retention/holds/:holdId/release` | `retention.manage`, recent sign-in | Release a hold |

Error codes: `HOLD_SUBJECT_INVALID` (400), `HOLD_SUBJECT_NOT_FOUND` and `HOLD_NOT_FOUND` (404), `HOLD_ALREADY_RELEASED` (409). Periods are the `retention.*` policies.
# Payment provider administration

`GET /admin/payment-providers` requires `payments.providers.read`; it returns adapters with capabilities (Stripe now reports `verifyWebhook: true`), provider configurations with `hasCredentials` but never encrypted credentials, and ordered routes. `POST /admin/payment-providers`, `PATCH /admin/payment-providers/:id`, and `PUT /admin/payment-providers/routes` require `payments.providers.manage` and recent authentication. Create takes a registered `providerKey`, `SANDBOX` or `PRODUCTION` mode, and optional write-only credentials (Stripe: `secretKey`, `webhookSigningSecret`; a malformed signing secret is `STRIPE_WEBHOOK_SECRET_INVALID`, dropping an existing one is `STRIPE_WEBHOOK_SECRET_REQUIRED`, `expectedAccountRef` is `STRIPE_ACCOUNT_REF_UNSUPPORTED`). Credentials are always replaced as a whole; when the saved ones cannot be read, a Stripe update without both `secretKey` and `webhookSigningSecret` is refused (`STORED_CREDENTIALS_UNREADABLE` for a missing signing secret). Update can enable, replace credentials, and set webhook/reconciliation status. Routes take `method` (for example `CARD`), nullable `country`, `marketId`, `currency`, and ordered `providerIds`. `POST /admin/payment-providers/:id/test-connection` requires manage and recent authentication, and is audited and rate limited (5 an hour for one person, `PAYMENT_TEST_LIMIT`). It asks the provider whether it accepts the saved key, with a read that moves no money, and answers `status` (`HEALTHY`, `FAILING`, `UNTESTED`) and `result`: `OK`, `CREDENTIALS_MISSING`, `CREDENTIALS_REFUSED`, or `UNAVAILABLE` when the provider did not answer, which says nothing about the key. It does not test the webhook's signing secret. Replacing credentials sets the status back to `UNTESTED`. Errors use the standard envelope.

# Failed jobs (T-NOTIFY-006)

`operations.failed_jobs` (operations staff and super admin) is required for:

| Method | Path | Result |
|---|---|---|
| GET | `/admin/failed-jobs?limit=20&offset=0&eventType=...&status=FAILED` | Page of failed outbox metadata |
| GET | `/admin/failed-jobs/:jobId` | Failed outbox metadata and attempt counts |
| GET | `/admin/failed-jobs/event-types` | `[{eventType, count}]` of the failed jobs, for the filter (T-WEB-019) |
| POST | `/admin/failed-jobs/:jobId/retry` | `{ id, status: "PENDING" }`; body `{ reason }` |

Retries are audited with actor, request ID, and reason. A repeated or concurrent retry
returns 409 `FAILED_JOB_ALREADY_RETRIED`. Payloads, headers, and raw errors are omitted.
If the retry queue is unavailable, the row is parked again and the API returns 503
`FAILED_JOB_QUEUE_UNAVAILABLE`.

# Notification templates (T-NOTIFY-002, ADR-0037)

Keys, channels and variables are defined in code; administrators write text. `notifications.templates.read` and `.manage` (operations staff and super admin) and `notifications.templates.publish` (super admin only; with recent authentication, ADR-0027) are required:

| Method | Path | Permission | Result |
|---|---|---|---|
| GET | `/admin/notification-templates/catalog` | read | Keys with channels, variables (`sensitive`, `optional`, `required`, sample), built-in text, and channel limits |
| GET | `/admin/notification-templates?key&channel` | read | Templates with all versions (newest first) and the markets for scope pickers |
| GET | `/admin/notification-templates/:id` | read | One template with its versions |
| POST | `/admin/notification-templates/preview` | read | `{valid, issues, title, body}`: checks a text and renders it with sample values only; stores nothing |
| PUT | `/admin/notification-templates/draft` | manage | Creates the slot if needed and creates or replaces its one draft. Body `{key, channel, locale: ar\|en, scope: GLOBAL\|COUNTRY\|MARKET, country?, marketId?, title?, body}` |
| PUT | `/admin/notification-templates/:id/versions/:version/whatsapp-approval` | manage | `{status, providerTemplateName?}`: records the WhatsApp provider's approval (WhatsApp templates only) |
| POST | `/admin/notification-templates/:id/versions/:version/publish` | publish | Publishes a draft; the published version is archived in the same transaction |
| POST | `/admin/notification-templates/:id/versions/:version/archive` | publish | Archives a draft or the published version (the built-in text applies again) |
| POST | `/admin/notification-templates/:id/versions/:version/rollback` | publish | Publishes a new version copied from an archived one (`sourceVersion`); history is kept |

Errors: 400 `TEMPLATE_INVALID` (details: `field` and `issue` such as `UNKNOWN_VARIABLE:name`, `SENSITIVE_ON_LOCK_SCREEN:name`, `SYNTAX`, `TOO_LONG:limit`, `MISSING_REQUIRED_VARIABLE:code`, `TITLE_REQUIRED`, `TITLE_NOT_ALLOWED`), 400 `TEMPLATE_KEY_UNKNOWN`, `TEMPLATE_CHANNEL_NOT_ALLOWED`, `SCOPE_INVALID`, `NOT_A_WHATSAPP_TEMPLATE`, `PROVIDER_TEMPLATE_NAME_REQUIRED`; 404 `TEMPLATE_NOT_FOUND`, `MARKET_NOT_FOUND`; 409 `VERSION_NOT_DRAFT`, `VERSION_ALREADY_PUBLISHED`, `VERSION_IS_DRAFT`, `VERSION_ARCHIVED`, `TEMPLATE_CHANGED`; 403 `RECENT_AUTH_REQUIRED` for publish, archive and rollback without a recent confirmation. Audit actions: `notification_template.draft_saved`, `.published`, `.archived`, `.rolled_back`, `.whatsapp_approval_set`.

`GET /me/notifications` items may carry `text: {ar, en}` (each `{title, body}` or null) when an administrator published a global in-app template for the type; absent means the app renders its own wording.

# Accounting reports (T-SETTLEMENT-006)

`GET /api/v1/admin/accounting/trial-balance?marketId=<uuid>&currency=<ISO-4217>&asOf=<ISO-8601>` requires `accounting.read` (Finance or Super Admin). The enveloped response contains account code, owner, names, classification, normal side, debit/credit totals and signed normal balance as **decimal minor-unit strings**, plus debit and credit totals and `balanced`. The cutoff is inclusive.

`GET /api/v1/admin/accounting/posting-rules` requires `accounting.read`. The enveloped response is an array of posting rules (T-SETTLEMENT-002, ADR-0038): `key`, `version`, `current` (the version a first posting uses), `kind`, `sourceType`, `accounts`, `review` (`status` `DEVELOPMENT` or `ACCOUNTING_APPROVED`, with `ref` and `date` or null) and `examples` (`name`, `input` as strings, `lines` with `code`, `ownerId`, `side`, `amountMinor` as a decimal string and `amount` rendered with the example currency exponent).

`GET /api/v1/admin/accounting/general-ledger.csv?marketId=<uuid>&currency=<ISO-4217>&from=<ISO-8601>&to=<ISO-8601>` requires the same permission. Start is inclusive, end exclusive. The audited streamed CSV has transaction id, posted at, source type/id, account code, debit, credit and memo. Amounts use the currency exponent. CSV cells are quoted and spreadsheet formula prefixes are escaped. A market/currency mismatch returns `MARKET_NOT_FOUND`; an invalid range returns `ACCOUNTING_INVALID_RANGE`.

### Ledger reports (T-SETTLEMENT-001)

Read-only reports under `/api/v1/admin/accounting/ledger-reports`, all requiring `accounting.read` (Finance, Super Admin). Each report is for **one market and its one currency** (`marketId` required; `currency` optional and must match the market), so nothing is summed across markets or currencies. Time is the transaction occurrence time; `from`, `to` and `asOf` are **inclusive**, so a closing balance equals the trial balance at the same instant. A range over 366 days returns `LEDGER_REPORT_RANGE_TOO_LARGE`, a reversed range `LEDGER_REPORT_INVALID_RANGE`, a bad cursor `LEDGER_REPORT_INVALID_CURSOR`. Amounts are decimal minor-unit strings; `exponent` is in the response. Totals come from SQL over the whole range or filter, never from the page.

- `GET /admin/accounting/ledger-reports/account-statement?accountId=` or `?code=&ownerId=` (omit `ownerId` for platform accounts), `from`, `to`, `cursor`, `limit` (1-500, default 100): opening (entries strictly before `from`), period debit/credit, closing, and entries ordered by `(occurred_at, entry id)` with a running balance on the account's normal side. `nextCursor` is opaque. `GET /admin/accounting/ledger-reports/account-statement.csv` streams the same data.
- `GET /admin/accounting/ledger-reports/merchants/:merchantId/statement[.csv]` and `GET /admin/accounting/ledger-reports/couriers/:courierId/statement[.csv]`: every ledger account of that owner with opening, period debit/credit and closing, plus `netPositionMinor` (positive: the party owes the platform).
- `GET /admin/accounting/ledger-reports/balances/:kind` (CSV: `GET /admin/accounting/ledger-reports/balances/:kind/export.csv`) where `kind` is `custody` (courier cash in hand), `receivables` (merchant and courier) or `payables` (merchant, courier and refunds): balances by counterparty as of `asOf`, non-zero by default (`includeZero=true`), optional `ownerId` and `ownerType`, keyset-paged by account id, with `totalCount` and totals for the whole filter. The chart has no merchant custody account.
- `GET /admin/accounting/ledger-reports/suspense[.csv]`: collection, remittance and overpayment suspense and the cash loss account, with period summaries and entries.

CSV exports carry a row type column (`OPENING`/`ENTRY`/`CLOSING`, or `ACCOUNT`/`TOTAL`/`NET_POSITION`), minor units plus a decimal column built with integer arithmetic, and are audited as `accounting.ledger_report_exported`. Plain negative amounts stay numeric; any other cell starting with `= + - @` is prefixed with a quote.

### Finance reports (T-SETTLEMENT-005)

Read-only, from immutable ledger rows; one market and its currency per report, decimal minor-unit strings with `exponent`, time = transaction occurrence time with both ends inclusive, the same range errors as above. Each has a `.csv` sibling with minor and formatted amounts, audited.

Under `/api/v1/admin/accounting/ledger-reports` (`accounting.read`):

- `GET /admin/accounting/ledger-reports/movements[.csv]?marketId&from&to`: per account code with entries up to `to` (all owners summed): `openingMinor`, `periodDebitMinor`, `periodCreditMinor`, `closingMinor` on the normal side, and `kinds[]` (per ledger kind: debit, credit, `transactionCount`). A reversal is listed under the reversed posting's kind with `reversal: true`.
- `GET /admin/accounting/ledger-reports/income-summary[.csv]?marketId&from&to`: revenue and expense lines (`netMinor` on the normal side, may be negative) with `kinds[]`; `totalRevenueMinor`, `totalExpenseMinor`, `operatingResultMinor`; `check.otherAccountsNetDebitMinor` (net debit movement of every other account) and `check.balanced`. `reviewStatus` is `DEVELOPMENT`.
- `GET /admin/accounting/ledger-reports/financial-position[.csv]?marketId&asOf`: asset, liability and equity codes: `balanceMinor` (normal side, all owners), `contraMinor` (owners on the wrong side), `ownersWithBalance`; totals, `cumulativeResultMinor` and `balanced` (assets − liabilities − equity = result to date).

A code missing from the chart is listed in `unclassified[]` and makes `balanced` false; it is never dropped.

Under `/api/v1/admin/settlements/reports` (`settlements.read`):

- `GET /admin/settlements/reports/payouts?marketId&from&to`: `settled[]` and `returned[]` by (stream, party type, method), `collections[]` by channel, and `ledgerCheck[]` for `SETTLED`, `FEE`, `RETURNED`, `COLLECTION` (`reportMinor`, `ledgerMinor`, `matches`), with `matches`, `differenceCount` and at most 100 `differences[]` (`NO_RECORD`, `NO_POSTING`, `AMOUNT_DIFFERS`). The ledger posting's occurrence time decides the period for both sides; a fee counts when it was posted. A row whose posting is missing has no ledger time, so its own outcome, return or decision time places it.
- `GET /admin/settlements/reports/payouts.csv`: one row per event (`PAYOUT_SETTLED`, `PAYOUT_FEE`, `PAYOUT_RETURNED`, `COLLECTION_CONFIRMED`; `_REVERSED` for a reversed fee or collection) with party name, amounts, ledger transaction and `check_result`; audited as `settlement.report_exported`.
- `GET /admin/settlements/reports/in-flight?marketId`: now: payouts `PREPARED`/`APPROVED`/`PROCESSING`/`UNKNOWN` (count, amount), statements waiting for approval, approved statements not fully paid or collected (not carried by an approved statement), recorded unconfirmed collections, and open payout cases by kind with the escalated count.

### Reports as documents **[Implemented, T-SETTLEMENT-010]**

Sixteen reports can be looked at as they will be printed and kept as Excel, Word or PDF. Each has a preview route, and the same path with `/file`. Both need the permission of the report itself and take `language=ar|en`.

- **Preview:** `{report, content, design}`: `content` is title, facts, warnings and tables of text cells (exact decimals such as `-1234.50`), at most 200 lines (`more: true` when there are others). Not audited.
- **File:** also `format=xlsx|docx|pdf` and `inline=true` to open it in the browser. It holds every line or is refused with 422 `REPORT_TOO_LONG` (xlsx 50,000 lines, pdf 10,000, docx 5,000), never cut short. Audited like the CSV of the same report, with format and language.
- The figures come from the same services as the JSON routes above. Instants are UTC.

| Path | Access | Asks |
|---|---|---|
| `GET /admin/accounting/report-documents/:report`, `GET /admin/accounting/report-documents/:report/file` | `accounting.read` | `report`: `account-statement` (`accountId`, or `code` with `ownerType` and `ownerId`), `merchant-statement`, `courier-statement` (`partyId`), `suspense`, `general-ledger`, `movements`, `income-summary`: `marketId, from, to`; `custody`, `receivables`, `payables` (`ownerType`, `ownerId`, `includeZero`), `trial-balance`, `financial-position`: `marketId, asOf` |
| `GET /admin/settlements/statements/:statementId/document`, `GET /admin/settlements/statements/:statementId/document/file` | `settlements.read` | A statement with its lines |
| `GET /admin/settlements/reports/payouts/document`, `GET /admin/settlements/reports/payouts/document/file` | `settlements.read` | `marketId, from, to` |
| `GET /admin/settlements/reports/in-flight/document`, `GET /admin/settlements/reports/in-flight/document/file` | `settlements.read` | `marketId` |
| `GET /admin/cash-reconciliation/document`, `GET /admin/cash-reconciliation/document/file` | `courier_cash.read` | `marketId` |

### Lists to choose from **[Implemented, T-WEB-019]**

No page of the console asks staff for an internal id. These read-only lists fill its pickers: everything is there without a search, A to Z, 50 a page with `cursor`; `q` narrows (at most 64 characters; Arabic spelling variants match), and `id` gives the one behind an id. Rows are `{id, name, nameAr, detail, detailAr, status, at}` in `{items, nextCursor}`.

| Path | Access | Contract |
|---|---|---|
| `GET /admin/choices/merchants` | `policies.read` | `marketId`; detail: the market |
| `GET /admin/choices/stores` | `policies.read` | `marketId, merchantId`; detail: the merchant |
| `GET /admin/choices/couriers` | `courier_cash.read` | `marketId`; detail: the city. No contact details |
| `GET /admin/choices/accounts` | `users.read` | `role=CUSTOMER\|COURIER\|STAFF`; detail: a masked phone or email. `q` as in the customer directory |
| `GET /admin/choices/deliveries` | `courier.pay.read` | `marketId, courierId`; newest first, by order number |
| `GET /admin/choices/ledger-accounts` | `accounting.read` | `marketId` → `[{code, nameAr, nameEn, ownerType, accounts}]` |
| `GET /admin/choices/ledger-parties` | `accounting.read` and `users.read` | `marketId, ownerType, code`: who has an account in that ledger |

# T-ORDER-008 pending amendments

For `ASK_ME` cash orders, `POST /api/v1/merchant/orders/:orderId/unavailable-items` creates a pending proposal when the market has an explicit `ordering.amendments` policy. It returns 409 `AMENDMENT_POLICY_NOT_CONFIGURED` otherwise. While pending, further availability changes and acceptance return 409 `AMENDMENT_PENDING`. `GET /api/v1/orders/:orderId` includes `pendingAmendment` with its id, deadline, proposed payable and effective lines; merchant detail includes the id, deadline and proposed payable. The customer can `POST /api/v1/orders/:orderId/amendment/approve` or `POST /api/v1/orders/:orderId/amendment/decline` with `Idempotency-Key` and optional `expectedStatus`. Both require order ownership. A missing or elapsed proposal returns 409. Approval applies a revision; decline cancels with `AMENDMENT_DECLINED`. T-ORDER-013: `pendingAmendment.onExpiry` (`CANCEL` \| `REMOVE_AND_CONTINUE`) is the snapshotted action; approve and decline take an optional `amendmentId`, and another pending proposal returns 409 `AMENDMENT_CHANGED` with nothing changed (the id is part of the idempotency payload). `GET /orders` reports `ACTION_REQUIRED` like the order read.

## Settlement statements (T-SETTLEMENT-004 R4, R5)

**[Implemented]** reads (R4) and Finance's run, submit, approve, return and void (R5) ([design](settlement-lifecycle.md#4-settlement-statements), ADR-0038). Payouts and collections are [below](#payouts-destinations-and-collections-t-settlement-004-r6). All amounts are decimal minor-unit strings with the currency's `exponent`. A statement's `netMinor` is signed (positive: the platform owes the party); `periodStart` is null for a party's first statement. Lists are newest first with an id `cursor` and `limit` (1-200, default 50); lines are paged by `afterLine`/`limit`.

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/admin/settlements/runs` | A (`settlements.prepare`, recent sign-in) | `{marketId, stream, cutoffAt}` (ISO 8601 with offset, not in the future). 201 with the run, `PENDING`; the worker builds it. 409 `SETTLEMENT_RUN_EXISTS` for the same market, stream and cutoff |
| POST | `/admin/settlements/statements/:statementId/submit` | A (`settlements.prepare`, recent sign-in) | `{expectedVersion, expectedHash}`; DRAFT to PENDING_APPROVAL |
| POST | `/admin/settlements/statements/:statementId/approve` | A (`settlements.approve`, recent sign-in) | `{expectedVersion, expectedHash}`; not the submitter (403 `FOUR_EYES_REQUIRED`). Posts the merchant offset, completes carries; a zero net becomes PAID |
| POST | `/admin/settlements/statements/:statementId/return` | A (`settlements.approve`, recent sign-in) | `{expectedVersion, expectedHash, reason}`; not the submitter; back to DRAFT |
| POST | `/admin/settlements/statements/:statementId/void` | A (`settlements.prepare`, recent sign-in) | `{expectedVersion, expectedHash, reason}`; DRAFT only; releases claims and carries |
| GET | `/admin/settlements/runs?marketId&stream` | A (`settlements.read`: Finance, Super Admin) | Runs with status, statement count and the parties skipped for an open draft |
| GET | `/admin/settlements/statements?marketId&stream&status&partyId&runId` | A (`settlements.read`) | Every status, with actors, `contentHash` and `version` |
| GET | `/admin/settlements/statements/:statementId` | A (`settlements.read`) | 404 `SETTLEMENT_STATEMENT_NOT_FOUND` |
| GET | `/admin/settlements/statements/:statementId/lines`, `/admin/settlements/statements/:statementId/lines.csv` | A (`settlements.read`) | Immutable lines in line order; `postedBeforePeriod` marks a late-committing entry. The CSV is audited (`settlement.statement_exported`) |
| GET | `/merchant/merchants/:merchantId/settlements` | M (`settlements.view`: OWNER) | Not a member: 404 `MERCHANT_NOT_FOUND`; another role: 403. Only statements that can no longer change (never DRAFT, PENDING_APPROVAL or VOIDED) |
| GET | `/merchant/merchants/:merchantId/settlements/:statementId` | M (`settlements.view`) | `{statement, lines, nextAfterLine, payouts, feeOwnershipChanges}`; another party's or a draft statement is 404 |
| GET | `/courier/earnings/statements`, `/courier/earnings/statements/:statementId` | K (`courier.work`) | The signed-in courier's own `COURIER_EARNINGS` statements, same visibility rule |

**Party names (R11):** the admin `StatementDto`, `PayoutDto`, `DestinationDto` and `AdjustmentDto` carry `partyName`, the party's display name or `null` when unknown (never contact details); merchant and courier views are unchanged.

The action routes answer with the updated statement. A stale `expectedVersion` is 409 `SETTLEMENT_VERSION_CONFLICT`, another `expectedHash` 409 `SETTLEMENT_HASH_MISMATCH`, a wrong state 409 `SETTLEMENT_NOT_DRAFT` or `SETTLEMENT_NOT_PENDING_APPROVAL`; the version and hash make a repeated request harmless, so these routes take no `Idempotency-Key`. Schedules are the policies `settlement.merchant_schedule` and `settlement.courier_schedule` (`frequency`, `weekday` 1 = Monday … 7 = Sunday, `dayOfMonth`, `cutoffLocalTime`, `timeZone` required, `generationDelayMinutes`, optional `minimumPayoutMinor`), changed through the policy API with `policies.finance.manage` and optionally `effectiveFrom`; no dashboard page edits them yet.

**Waiting before payment (D-074l):** the schedules take an optional `payoutWaitDays` (0–60; absent means none). A statement may be paid from local midnight, in the schedule's time zone, of the local date of `periodEnd` plus that many days. Statement views and payout views (while `PREPARED` or `APPROVED`) carry `payableFrom` (null when nothing waits). Preparing, approving, marking sent and executing earlier is 422 `PAYOUT_WAITING_PERIOD` (`details[0] = {field: payableFrom, issue: <instant>}`); `amountMinor` uses only statements that may be paid already. Sent payouts and collections are not affected. A remainder carried into a later statement waits with that statement.

## Payouts, destinations and collections (T-SETTLEMENT-004 R6)

**[Implemented]** ([design](settlement-lifecycle.md#5-payouts-and-collections)). Manual only: the system records and posts what people did and sends no money. Reads need `settlements.read`. Every `POST` needs its own permission, a recent sign-in (403 `RECENT_AUTH_REQUIRED`) and an `Idempotency-Key`. Four-eyes pairs are checked by user id, for every role (403 `FOUR_EYES_REQUIRED`).

| Method | Path | Permission | Body and result |
|---|---|---|---|
| GET | `/admin/settlements/payouts?marketId&partyId&statementId&status`, `/admin/settlements/payouts/:payoutId` | `settlements.read` | Payouts with `allocations`, `maskedDestination`, `approvalHash`, `version`, `partyName`. `statementId` (uuid) keeps only payouts with an allocation to that statement |
| POST | `/admin/settlements/payouts` | `payouts.propose` | `{partyType, partyId, marketId, method, destinationId, allocations[] or amountMinor, retryOfPayoutId?}`; 201. `amountMinor` fills the oldest statements first |
| POST | `/admin/settlements/payouts/:id/approve` | `payouts.approve` | `{expectedVersion, expectedHash}`; not the preparer |
| POST | `/admin/settlements/payouts/:id/reject` | `payouts.approve` | `{expectedVersion, reason}`; not the preparer |
| POST | `/admin/settlements/payouts/:id/cancel` | `payouts.propose` | `{expectedVersion, reason}`; before sending. An approved payout also needs `payouts.approve` (403 `PAYOUT_CANCEL_NEEDS_APPROVER`) |
| POST | `/admin/settlements/payouts/:id/mark-sent` | `payouts.execute` | `{expectedVersion, externalReference}`. Record it **before** making the transfer or handover |
| POST | `/admin/settlements/payouts/:id/confirm` | `payouts.execute` | `{expectedVersion, evidenceReference}`; not the sender; posts N12/N13 |
| POST | `/admin/settlements/payouts/:id/report-failed` | `payouts.execute` | `{expectedVersion, evidenceReference, failureCode?}`; not the sender |
| POST | `/admin/settlements/payouts/:id/report-unknown` | `payouts.execute` | `{expectedVersion}`; the amount stays reserved |
| POST | `/admin/settlements/payouts/:id/execute` | `payouts.execute` | **R7**, provider payouts only: `{expectedVersion}`. `APPROVED`→`PROCESSING` and `payout.execute_requested` in one transaction; the worker calls the provider with key `payout:<id>`. Cancels with 200 `materialChange` if the terms or destination changed |
| POST | `/admin/settlements/payouts/:id/fee` | `payouts.execute` | **R7**: `{expectedVersion, feeMinor, reference}`; a payout that succeeded; once (409 `PAYOUT_FEE_ALREADY_RECORDED`); not the sender (403 `FOUR_EYES_REQUIRED`); at most the payout (422 `PAYOUT_FEE_INVALID`); posts N14 (platform bears it, D-041); never for cash |
| POST | `/admin/settlements/payouts/:id/recheck` | `payouts.reconcile` | **R7**: makes the open case due now; the worker reads the provider, never this request |
| POST | `/admin/settlements/payouts/:id/not-found/propose` | `payouts.reconcile` | **R7**: `{expectedVersion, reason}`; refused (422 `PAYOUT_TOO_YOUNG`, `PAYOUT_NOT_ENOUGH_NOT_FOUND_CHECKS`) until the age and the spaced "not found" checks of `settlement.reconciliation` are met |
| POST | `/admin/settlements/payouts/:id/not-found/approve` | `payouts.reconcile` | **R7**: `{expectedVersion}`; not the proposer or the sender (403 `FOUR_EYES_REQUIRED`); the payout fails and the reservation is released |
| POST | `/admin/settlements/payouts/:id/return/propose` | `payouts.reconcile` | **R7**: `{expectedVersion, evidenceReference, evidenceFileId?}` (private `PAYOUT_EVIDENCE` upload); a payout that succeeded; not cash (422 `PAYOUT_CASH_NOT_RETURNABLE`) |
| GET | `/admin/settlements/payouts/:id/return-evidence` | `payouts.reconcile` | **R7**: a 5-minute link to the private return evidence file; audited |
| POST | `/admin/settlements/payouts/:id/cancel-unsent` | `payouts.approve` | **R7**: `{expectedVersion, reason}`; a provider payout still `PROCESSING` whose provider call was never started; not the sender (403 `FOUR_EYES_REQUIRED`); 409 `PAYOUT_CALL_STARTED` otherwise |
| POST | `/admin/settlements/payouts/:id/return/approve` | `payouts.reconcile` | **R7**: `{expectedVersion}`; not the proposer; reverses `payout.settled`, status `RETURNED`; the amount is due again on the next statement |

**R7:** `POST /api/v1/settlements/payout-webhooks/:providerKey` is public and signature-verified (not in OpenAPI); de-duplicated per provider event. Manual outcome routes (`mark-sent`, `confirm`, `report-failed`, `report-unknown`) refuse a `PROVIDER` payout (`PAYOUT_USE_EXECUTE`, `PAYOUT_PROVIDER_OUTCOME`). `PROVIDER` is accepted in `settlement.payouts.methods` but a payout is only prepared with `PAYOUT_PROVIDER=fake-sandbox` and never in production (422 `PAYOUT_PROVIDER_NOT_AVAILABLE`). `settlement.reconciliation` gained `firstDelaySeconds`, `multiplierBps`, `maxDelaySeconds`, `escalateAfterChecks`, `escalateAfterSeconds`, `processingStaleSeconds`, `notFoundConfirmations`, `sweepSeconds`, `providerTimeoutSeconds` (a provider call or read that has not answered by then counts as unknown). The payout view gains `providerKey`, `providerRef`, `feeMinor`/`feeReference`, return fields and `cases`.
| GET | `/admin/settlements/destinations?marketId&partyId` | `settlements.read` | Masked only |
| POST | `/admin/settlements/destinations` | `payout_destinations.manage` | `{partyType, partyId, marketId, method, details:{name, bankName?, accountNumber?, iban?, phone?}}`; 201. Details are never returned |
| POST | `/admin/settlements/destinations/:id/verify\|reject\|retire` | `payout_destinations.manage` | `verify`: not the proposer; also from `REVERIFICATION_REQUIRED`. `reject`, `retire`: `{reason}` |
| GET | `/admin/settlements/payout-providers` | `payments.providers.read` | Per provider: whether a webhook secret is stored or comes from the environment, `version`, rotation time, previous-secret expiry. Never a secret |
| PUT | `/admin/settlements/payout-providers/:providerKey/webhook-secret` | `payments.providers.manage` | Recent sign-in. `{webhookSigningSecret, overlapHours: 0–168, expectedVersion}`; write-only. 409 `PAYOUT_PROVIDER_ACCOUNT_CHANGED`; 422 `PAYOUT_SECRET_UNCHANGED`, `PAYOUT_SECRET_OVERLAP_INVALID`, `INVALID_CREDENTIALS`, `CREDENTIALS_KEY_MISSING`, `PAYOUT_PROVIDER_NOT_AVAILABLE` |
| DELETE | `/admin/settlements/payout-providers/:providerKey/previous-webhook-secret` | `payments.providers.manage` | Recent sign-in. 409 `PAYOUT_SECRET_NO_PREVIOUS` |
| GET | `/admin/settlements/collections?statementId&status` | `settlements.read` | Recorded receipts |
| POST | `/admin/settlements/collections` | `payouts.execute` | `{statementId, amountMinor, channel, externalReference}`; 201 |
| POST | `/admin/settlements/collections/:id/confirm\|reject` | `payouts.execute` | `confirm`: not the recorder; posts N15. `reject`: `{reason}` |

Destinations carry `status` (now also `REVERIFICATION_REQUIRED`), `reverificationRequiredAt` and `reverificationPayoutId`. With the policy `settlement.destination_after_return` on, its default ([D-052](settlement-lifecycle.md#after-a-bank-return-t-settlement-007-d-052)), preparing, approving, executing and `mark-sent` of a payout to such a destination answer 422 `PAYOUT_DESTINATION_REVERIFICATION_REQUIRED`.

Errors (stable codes): `PAYOUT_METHOD_NOT_ENABLED`, `PAYOUT_DESTINATION_NOT_VERIFIED`, `PAYOUT_DESTINATION_INVALID`, `PAYOUT_DETAILS_KEY_MISSING` (503), `PAYOUT_CASH_INCREMENT`, `PAYOUT_BELOW_MINIMUM`, `PAYOUT_ABOVE_MAXIMUM`, `PAYOUT_OVER_ALLOCATED`, `PAYOUT_ALLOCATION_INVALID`, `PAYOUT_ALLOCATION_MISMATCH`, `PAYOUT_STATEMENT_NOT_PAYABLE`, `PAYOUT_OUTCOME_UNKNOWN`, `PAYOUT_RETRY_NOT_ALLOWED`, `PAYOUT_STATE`, `PAYOUT_VERSION_CONFLICT`, `PAYOUT_HASH_MISMATCH`, `PAYOUT_EXPIRED`, `PAYOUT_MATERIAL_CHANGE` (409: the payout was cancelled and released), `PAYOUTS_DISABLED`, `COLLECTION_NOT_ALLOWED`, `COLLECTION_EXCEEDS_RECEIVABLE`, `COLLECTION_STATE`.

The merchant and courier statement detail (`…/settlements/:statementId`, `…/earnings/statements/:statementId`) also returns `payouts`: only sent ones (`PROCESSING`, `UNKNOWN`, `SUCCEEDED`, `FAILED`, `RETURNED`), with this statement's amount and the masked destination. Policies: `settlement.payouts` (`methods`, empty by default; `proposalExpiryHours`; `feeBearer` `PLATFORM`; optional `maxSinglePayoutMinor`) and `settlement.reconciliation`.

## Ledger adjustments (T-SETTLEMENT-002 R8)

An adjustment is a template posting or a manual reversal, **proposed** by one person and **approved** by another; nothing is posted until the approval. Every write needs a recent sign-in and an `Idempotency-Key`. Amounts are whole minor units as strings.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/admin/ledger/adjustments?status&marketId&partyId&cursor&limit` | `accounting.read` | Newest first |
| GET | `/admin/ledger/adjustments/:adjustmentId` | `accounting.read` | `version` and `approvalHash` to approve against |
| POST | `/admin/ledger/adjustments` | `ledger.adjustments.propose` | `{kind, reason, marketId?, partyId?, amountMinor?, reversesTransactionId?, evidenceFileId?}`; 201. `kind` is a template (`marketId`, `partyId`, `amountMinor` required) or `REVERSAL` (`reversesTransactionId` required). Only kinds listed by policy `ledger.adjustments` |
| POST | `/admin/ledger/adjustments/:adjustmentId/approve` | `ledger.adjustments.approve` | `{expectedVersion, expectedHash}`; not the proposer; posts once; 200 |
| POST | `/admin/ledger/adjustments/:adjustmentId/reject` | `ledger.adjustments.approve` | `{expectedVersion, reason}`; not the proposer; 200 |

Kinds: `COMMISSION_UNDERCHARGED`, `COMMISSION_OVERCHARGED`, `MERCHANT_GOODWILL_CREDIT`, `COURIER_GOODWILL_CREDIT`, `COURIER_RECEIVABLE_RECOVERY`, `REVERSAL`. `COURIER_PAY_REDUCTION` and `MERCHANT_RECEIVABLE_WRITE_OFF` exist but cannot be enabled. `evidenceFileId` is a finished private `LEDGER_ADJUSTMENT_EVIDENCE` upload of the proposer (upload purpose permitted with `ledger.adjustments.propose`), checked again at approval.

Policies: `ledger.adjustments` (PLATFORM: `proposalExpiryHours` 1–720, default 72; `enabledTemplates`, default the commission and goodwill templates plus `REVERSAL`) and `settlement.courier_receivable_offset` (MARKET: `enabled`, default `false`; D-038).

Statuses: `PROPOSED` → `APPROVED` | `REJECTED` | `EXPIRED` (forward only; an expired proposal is closed by the hourly worker job and cannot be approved).

Errors (stable codes): `ADJUSTMENT_NOT_FOUND`, `ADJUSTMENT_STATE` (already decided), `ADJUSTMENT_VERSION_CONFLICT`, `ADJUSTMENT_HASH_MISMATCH`, `ADJUSTMENT_EXPIRED`, `ADJUSTMENT_RULE_CHANGED`, `FOUR_EYES_REQUIRED`, `ADJUSTMENT_TEMPLATE_DISABLED`, `ADJUSTMENT_TEMPLATE_GATED`, `ADJUSTMENT_TERMS_REQUIRED`, `ADJUSTMENT_AMOUNT_INVALID`, `ADJUSTMENT_REASON_REQUIRED`, `ADJUSTMENT_PARTY_NOT_FOUND`, `EVIDENCE_NOT_ATTACHABLE`, `ADJUSTMENT_COURIER_OFFSET_DISABLED`, `ADJUSTMENT_ABOVE_RECEIVABLE`, `ADJUSTMENT_REVERSAL_OF_REVERSAL`, `ADJUSTMENT_ALREADY_REVERSED`, `ADJUSTMENT_REVERSAL_PENDING`, `ADJUSTMENT_SETTLEMENT_OWNED`, `ADJUSTMENT_NOT_REVERSIBLE` (only adjustment postings can be reversed), `ADJUSTMENT_REVERSAL_NEGATIVE_RECEIVABLE`, `ADJUSTMENT_ABOVE_EARNINGS`, `ADJUSTMENT_TERMS_MISMATCH`, `ADJUSTMENT_ALREADY_POSTED`, `LEDGER_TRANSACTION_NOT_FOUND`.

## Office and courier cash (T-SETTLEMENT-008)

Under `/api/v1/admin/office-cash`; reads need `accounting.read`, writes a recent sign-in and an
`Idempotency-Key`. Rules: [settlement-lifecycle §13](settlement-lifecycle.md#13-office-and-courier-cash-t-settlement-008).

| Route | Permission | Notes |
|---|---|---|
| `GET /admin/office-cash/overview?marketId` | `accounting.read` | Balances, enabled flows, bank name, transfer limit with its parts, open shortages, held money, courier shortages |
| `GET /admin/office-cash/records` | `accounting.read` | `marketId`, `type`, `status`, `cursor`, `limit` (≤100) |
| `GET /admin/office-cash/records/:recordId` | `accounting.read` | One record |
| `GET /admin/office-cash/records/:recordId/evidence?which=PROPOSAL\|DECISION` | `accounting.read` | Short-lived link, audited |
| `POST /admin/office-cash/records` | `office_cash.record` | `type`, `marketId`, `reason` and the fields of the type |
| `POST /admin/office-cash/records/:recordId/confirm` | `office_cash.approve` | `expectedVersion`; a deposit also `bankReceivedMinor`, `returnedMinor`, `bankReference`, `evidenceFileId` |
| `POST /admin/office-cash/records/:recordId/reject` | `office_cash.approve` | `expectedVersion`, `reason`; never a deposit |

Evidence is a private upload with purpose `OFFICE_CASH_EVIDENCE`. Cash discrepancies now carry
`broughtMinor`; reviewing one with missing cash waiting for confirmation is `409 CASH_PAYMENT_PENDING`.
Main error codes: `OFFICE_CASH_DISABLED`, `OFFICE_CASH_NOT_APPROVED`, `OFFICE_CASH_INSUFFICIENT`,
`OFFICE_CASH_BALANCE_TOO_LOW`, `FOUR_EYES_REQUIRED`, `OFFICE_CASH_OWN_RECORD`,
`COMPANY_TRANSFER_ABOVE_LIMIT`, `OFFICE_COUNT_STALE`.

## T-ORDER-010 cash order limits

Two optional policies (D-021), **off until set**; no amount is approved or seeded.

| Policy | Scopes, permission | Value |
|---|---|---|
| `customer.cash_value_limit` | MARKET; `policies.finance.manage` (recent sign-in) | `{newMaxPayable?, establishedMaxPayable?}`, each `{amountMinor, currency}` in the market currency and above zero. Empty = no limit. A limit for established customers needs one for new customers that is not higher |
| `customer.cash_frequency_limit` | PLATFORM, COUNTRY, MARKET; `policies.operations.manage` | `{maxOrders?, windowHours?}` (1–1000 orders, 1–720 h), both or neither. Counted per customer and market |

"Established" is the `customer.cash_orders` definition. The amount compared is the server's payable total (cash rounded); equal to the limit passes. `POST /checkout/quote` (CASH) refuses early; `POST /orders` decides again under the per-customer lock, in the placement transaction. 422 `CASH_ORDER_VALUE_LIMIT` or `CASH_ORDER_FREQUENCY_LIMIT`; `details` holds `{field: "alternative", issue: "ONLINE"}` only when the order could be paid online (card on, provider route, platform delivery). Online orders are neither limited nor counted. The limits apply **at placement only**: a later change to an accepted order's total never refuses or cancels it.

Counted in the window (by `placedAt`): cash orders in `PLACED`, `ACCEPTED`, `PREPARING`, `READY`, `COMPLETED`; `CANCELLED` with `CUSTOMER_REQUEST` (not when the store had reported a missing item on it) or `CUSTOMER_ASKED_SUPPORT` (not when support recorded another party as responsible); `FULFILLMENT_FAILED` only once the incident is resolved as customer-caused. An order whose delivery failed and awaits resolution is not counted either. Not counted: `REJECTED`, `EXPIRED`, and every other cancellation or failure.

Not built, because the owner has not defined them: restriction for suspected fraud and for an unresolved financial obligation.

## Wrong or missing items (T-PAYMENT-009)

Claims about an item of a **delivered cash order**. Development rules (D-173i to D-173l): no accountant has approved them. The server computes every amount. Off unless the market's policy `orders.item_claims` is on. Lists are [paged](#capped-finance-lists); amounts are strings of minor units. `openapi.json` is authoritative for bodies.

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/orders/:orderId/claims` | C (own) | `{canClaim, reason, deadline, currency, items[] (claimableQuantity), claims[]}`; `reason` is `NOT_OFFERED`, `NOT_DELIVERED`, `NOT_CASH`, `CASH_NOT_RECORDED`, `TOO_LATE` or `NOTHING_LEFT` |
| POST | `/orders/:orderId/claims` **(I)** | C (own) | `{kind: WRONG\|MISSING, items: [{orderItemId, quantity}], photoFileId, note?}`; 409 `CLAIM_<reason>`, `ITEM_ALREADY_CLAIMED`; 422 `CLAIM_ITEMS_INVALID`, `EVIDENCE_NOT_ATTACHABLE` |
| POST | `/orders/:orderId/claims/:claimId/replacement-response` | C (own) | `{accept}` |
| POST | `/orders/:orderId/claims/:claimId/replacement-received` | C (own) | `{received}` |
| GET | `/merchant/stores/:storeId/claims` | member with `orders.handle` | The branch's claims: items and amounts, no customer identity |
| GET | `/merchant/stores/:storeId/claims/:claimId/photo` | same | A 5-minute link |
| POST | `/merchant/stores/:storeId/claims/:claimId/answer` | same | `{response: AGREE\|DISAGREE\|UNSURE, note?}`, once (409 `CLAIM_ALREADY_ANSWERED`) |
| POST | `/merchant/stores/:storeId/claims/:claimId/replacement`, `/merchant/stores/:storeId/claims/:claimId/replacement/withdraw` | same | Offer to send the item, once (409 `REPLACEMENT_ALREADY_OFFERED`), or take the offer back |
| GET | `/courier/claims` | courier who collected the cash | Items only: no amounts, photo or customer |
| POST | `/courier/claims/:claimId/answer` | same | As the store's answer |
| GET | `/admin/claims?marketId&status&orderId`, `/admin/claims/:claimId`, `/admin/claims/:claimId/photo` | `payments.read` | The photo link is audited |
| POST | `/admin/claims/:claimId/proposals` **(I)** | `refunds.propose`, recent sign-in | `{result: STORE_AT_FAULT\|PLATFORM_AT_FAULT\|NOT_PROVED\|CAUSE_UNKNOWN, goodwill?, note}`; 409 `CLAIM_AWAITING_ANSWERS`, `REPLACEMENT_PENDING`, `NOTHING_TO_REFUND`, `GOODWILL_NOT_SET`, `GOODWILL_NOT_ALLOWED` |
| POST | `/admin/claim-proposals/:id/approve`, `/admin/claim-proposals/:id/reject` **(I)** | `refunds.approve`, recent sign-in, not the proposer | Approval creates the cash refund and its entry; 409 `CLAIM_AMOUNT_CHANGED`; 422 `CLAIM_REFUNDS_DISABLED` |
| POST | `/admin/claim-proposals/:id/withdraw` **(I)** | the proposer, `refunds.propose`, recent sign-in | |
| POST | `/admin/claims/:claimId/replacement-outcome` | `refunds.propose` | `{delivered, note}` for an accepted replacement |
| POST | `/admin/claims/:claimId/courier-reviews`, `/admin/claim-courier-reviews/:id/confirm\|reject` | `deliveries.manage`, two people | Records a finding; charges nothing |

Paying back uses the existing cash refund routes (`/admin/cash-refunds/…`), reason `ITEM_CLAIM`. `ITEM_CLAIM_PHOTO` is a private upload purpose (PNG or JPEG, 10 MiB). Store types carry `sellsFood` (default true), which picks the claim window. Notification types: `ITEM_CLAIM_TO_ANSWER`, `ITEM_CLAIM_REPLACEMENT_OFFERED`, `ITEM_CLAIM_REPLACEMENT_ACCEPTED`, `ITEM_CLAIM_DECIDED`.
