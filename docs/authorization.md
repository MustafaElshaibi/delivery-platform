# Authorization: rules and test coverage (T-SEC-001)

Roles, permissions and sessions are described in [identity-and-access.md](identity-and-access.md). This page records what the authorization tests prove, and what they do not. Which fields each party reads and writes: [field-access.md](field-access.md).

## Rules

| Case | Answer |
|---|---|
| No valid session, or the account is suspended | 401 `UNAUTHENTICATED` |
| Session lacks the permission (permissions are limited to the signing-in application) | 403 `FORBIDDEN` |
| Resource of another customer, courier, merchant or branch | 404, with the same code as an unknown id |
| Another courier's offer | 409 `OFFER_NOT_AVAILABLE` |
| Member in scope whose merchant role lacks the capability | 403 `FORBIDDEN` |
| Suspended merchant | reads allowed, writes 403 `MERCHANT_NOT_ACTIVE` |
| Merchant waiting for review (ADR-0049) | setup allowed; member and courier changes, opening a branch and public pictures 403 `MERCHANT_NOT_ACTIVE` |
| Staff who are members of the merchant (ADR-0049) | accepting, rejecting or withdrawing its documents 403 `MERCHANT_DOCUMENT_SELF_REVIEW` |
| Owner membership without a verified second factor (D-061a) | 403 `MFA_REQUIRED`; left out of lists, branch scope and realtime rooms |

A resource reached through another one (an order through its branch) answers with the resource's own 404 (`MembershipAccess.forStore(..., { notFound })`), so ids of other tenants cannot be probed.

## Suites

| Suite (`apps/api/test/integration`) | Proves |
|---|---|
| `authorization-routes.int-spec.ts` | Every authenticated route. The running app's routes and `@RequirePermissions` match the hand-written [matrix](../apps/api/test/helpers/authz-matrix.ts); no session → 401; each of 7 personas (customer, courier, merchant owner, support, finance, operations, super admin) is refused exactly where the permission is missing; a suspended customer, courier, owner and staff member get 401 on every route; step-up per route (below); permissions decided in services (role grants, staff accounts, policy changes) |
| `authorization-ownership.int-spec.ts` | Real resources of one tenant requested by another with the same permission, with positive controls; merchant member roles and branch scope |
| `owner-second-factor.int-spec.ts` | Owners without a factor on every `merchant.portal` route (merchant console and customer app); becoming an owner on an open session; realtime; fresh proof for sign-in settings; factor reset |
| `role-revocation.int-spec.ts` | Losing a role ends the sessions of its application and no other: REST, refresh, sign-in, push tokens |
| `realtime.int-spec.ts` | Server-assigned rooms; revoked sessions and removed members leave; what an open socket loses at the periodic re-check |

A new authenticated route fails the first suite until it is added to the matrix: its permission in `ROUTES` and, unless it is a `GET` without step-up, one line in `STEP_UP` (`yes`, or `no('why')`). A new business policy needs a line in `POLICY_STEP_UP`. When a route takes a resource id, also add an ownership row to the second suite.

Anything that acts on a merchant membership must go through `MembershipAccess`: it is the only place the owner second-factor rule is applied. Pass it the request's principal (`mfaVerified`), never a bare user id; for a question about another account use `relatesToStore`.

## Step-up per route (T-AUTH-018)

The suite fails when a mutating route has no `STEP_UP` line, when the line differs from the route's `@RequireRecentAuth`, and when the real pipeline disagrees: with a stale sign-in every route is called once and answers `RECENT_AUTH_REQUIRED` exactly where the matrix says `yes`. The two policy write routes are decided per policy and checked for every policy key. A `no` route is only proven not to ask for confirmation; its empty request may be refused for other reasons.

### Step-up decisions left open

D-002c does not clearly cover these, so they do not ask for step-up (`Open:` in the matrix). They are for the owner to decide:

- order cancellation by staff (can cause an automatic refund), incident resolution, handover confirmation, lifting a customer's cash block;
- suspending and activating accounts; courier approve, reject, suspend and reinstate (approval grants the `COURIER` role);
- merchant creation, status, branches, coverage, branch suspension and verification documents (staff and merchant side);
- market, country and other geography changes, commercial activation included;
- store types: creating one, switches and flags of unregulated types, and withdrawing a document's acceptance;
- operations, branding and map provider policies;
- notification template drafts and WhatsApp approval records (publishing is gated);
- failed-job retry and placing a retention hold (releasing one is gated).

Item claim permissions (T-PAYMENT-009): the customer acts on their own order only (another's is 404); a store member needs `orders.handle` on that branch and sees no customer identity; a courier sees only claims about cash they collected, items only. Staff read with `payments.read`, propose with `refunds.propose` and decide with `refunds.approve` (recent sign-in, `Idempotency-Key`, never one's own proposal: service check plus CHECK); the courier review needs `deliveries.manage` and two people. All routes are in `authz-matrix.ts`; ownership cases are in `test/integration/item-claims.int-spec.ts`.

## Ownership coverage by module

| Resource | Routes proven against another tenant | Not proven |
|---|---|---|
| Customer addresses | read, change, delete, set default, use in a quote | |
| Customer cart, quotes, orders | cart line change/remove, quote read, order read/history/cancel, delivery code, ordering with another's quote | |
| Support tickets (T-SUPPORT-001) | read, reply, list by another customer, merchant and courier; opening a ticket on another's order (404 `ORDER_NOT_FOUND`); a colleague's ticket. `support-tickets.int-spec.ts` adds branch scope, offered-but-not-assigned couriers and application isolation of one account | |
| Reviews (T-REVIEW-001) | another customer reading or writing a review (404); branch reviews by another merchant (404) and by staff members of the merchant without `reviews.view` (403). `reviews.int-spec.ts` adds another branch's manager and checks that merchant and public answers carry no customer or courier | |
| Account | sessions, notification read, own push device tokens (T-NOTIFY-003), verification confirm, lists | MFA-pending sessions per route |
| Customer payments and amendments | checkout session and payment status (`online-payments.int-spec.ts`), amendment approve and decline (`order-revisions.int-spec.ts`) | |
| Merchant branches, catalog, stock, closures | every `/merchant/stores/*` route that changes or reads a branch; foreign ids under one's own branch; branch-scoped members. The catalogue import's file and preview are in the table, its confirmation and a foreign product id inside a file in `catalog-import.int-spec.ts` | |
| Store offers (ADR-0048) | list, read, draft, activate, pause, resume, budget, end by another merchant (404) and by STAFF (403); another branch's offer id under one's own branch. Platform codes are staff routes by permission. `/admin/store-offers` needs `promotions.read` or `promotions.manage` and only stops an offer | |
| Merchant team and documents | list, invite, remove, list/add/download documents; OWNER/MANAGER/STAFF; rejected merchant → 404 | |
| Merchant orders | list, read, accept, reject, prepare, ready, confirm return; unavailable-items checks `orders.handle` and branch membership (cross-merchant 404 in `order-revisions.int-spec.ts`) | |
| Merchant couriers and nominations | list, nominate, revoke, end (T-DELIVERY-011): another merchant → 404, STAFF → 403, a nomination is visible and answerable only by the verified phone it names | |
| Merchant settlement statements | list and read (T-SETTLEMENT-004 R4, `settlement-statements.int-spec.ts`): another merchant's path and statement id, a draft, a MANAGER without `settlements.view` | |
| Courier earnings statements | list and read: another courier's statement and a merchant statement by id (same suite) | |
| Courier offers and deliveries | accept, decline, every delivery action, current offer/delivery | a superseded courier is covered by `reassignment.int-spec.ts` only |
| Courier location, earnings, cash | location and earnings take no id (own account only); earnings with completed deliveries on both sides never show the other courier's; cash is staff-only | |
| Settlement statements by branch | the list and one statement: another merchant, and a branch-scoped MANAGER or STAFF (ownership suite) | |
| Refunds | through another order's payment attempt or failed refund (`online-refunds`, `cash-refunds`); cancelling a colleague's proposal; another person's evidence | |
| Payouts and destinations | another party's or market's destination or statement is refused (`settlement-payouts.int-spec.ts`) | a destination is proposed for any party id: whether the party exists is not checked |
| Files | courier documents, merchant documents, product pictures after removal | branding files beyond the permission check |
| Staff (`/admin/*`) | by permission | staff are platform-wide: there is no per-market or per-city staff scope |

Realtime bound: session revocation (a revoked account role included, T-SEC-004), suspension and member removal act at once through the worker. Everything else (a rejected merchant, a changed branch scope, a connection racing a removal, a lost event) is applied by the gateway's re-check, at most 5 minutes later ([realtime events](realtime-events.md)). A new connection with a revoked session or role is refused.

Refund permissions (T-PAYMENT-004 S4): `payments.read` (FINANCE, SUPPORT, OPS_ADMIN) lists proposals; `refunds.propose` (FINANCE, SUPPORT) proposes and cancels one's own; `refunds.approve` (FINANCE) approves, rejects and cancels any. SUPER_ADMIN holds all. Four eyes is by user id: the proposer can never decide, whatever their role (service check plus a `refund_requests` CHECK). Every mutation needs a recent sign-in and an `Idempotency-Key`; all are in the authorization matrix (`authz-matrix.ts`).

Cash refund permissions (T-PAYMENT-004 S7): proposing and deciding use `refunds.propose` / `refunds.approve` as above; `payments.read` lists cash refunds; `refunds.disburse` (FINANCE, SUPER_ADMIN) records, confirms and rejects the payment, reads its evidence and uploads `REFUND_EVIDENCE`. Nobody confirms or rejects what they recorded (service check plus a CHECK). Every mutation needs a recent sign-in and an `Idempotency-Key`. Evidence files are private and readable only through the disbursement route (audited).

Reconciliation permissions (T-PAYMENT-005 S5): `payments.read` lists and reads cases; `payments.reconcile` (FINANCE, SUPER_ADMIN) rechecks, proposes, approves and rejects, always with a recent sign-in. "Not found at the provider" needs two different users (service check plus a table CHECK); no route can mark a payment or refund as succeeded.

Support and audit (T-SUPPORT-001, T-WEB-009): `support.own` is self-service for CUSTOMER, COURIER and MERCHANT accounts in their own applications (no staff role implies it); `support.read` belongs to SUPPORT, OPS_ADMIN, FINANCE and SUPER_ADMIN; `support.manage` to SUPPORT, OPS_ADMIN and SUPER_ADMIN; `audit.read` (OPS_ADMIN, FINANCE, SUPER_ADMIN) reads `GET /admin/audit-logs`, which has no write counterpart. No support permission allows any change to an order, payment or role.

Reviews (T-REVIEW-001, ADR-0042): the customer writes under `orders.own`; `reviews.read` and `reviews.moderate` belong to SUPPORT, OPS_ADMIN and SUPER_ADMIN; the merchant capability `reviews.view` (branch scope) to OWNER and MANAGER. No merchant can hide or change a review.

Insights (T-WEB-020): `insights.read` belongs to OPS_ADMIN, FINANCE and SUPER_ADMIN, not to SUPPORT (D-171). Courier ratings in it need `reviews.read` too, also in the downloaded report. The page's list of cities needs `policies.read`, which these roles have.

Sales (T-MERCHANT-011): the merchant capability `sales.view` (branch scope) belongs to OWNER and MANAGER, not to STAFF. `authorization-ownership.int-spec.ts` tries every other role and another merchant.

Outgoing money (T-PAYMENT-008, ADR-0043): `payments.outgoing.hold` (FINANCE, OPS_ADMIN, SUPER_ADMIN) reads the state and places a hold; `payments.outgoing.release` (FINANCE, SUPER_ADMIN) proposes, approves and rejects a release. Nobody decides their own proposal (service check, CHECKs and triggers). Every mutation needs a recent sign-in and an `Idempotency-Key`.

Prescription mark (T-CATALOG-005, D-069): the branch product list and setting or removing the mark are `merchants.manage`, without step-up, with a reason and an audit row. A merchant with `catalog.manage` may only turn the mark on.

Store types (T-MERCHANT-007, ADR-0046): `store_types.manage` belongs to OPS_ADMIN and SUPER_ADMIN, as `merchants.manage` does. For a regulated type, enabling it in a market, ending `regulated` or dropping a required document also needs `markets.activate`, step-up and a reason; the service decides, so the matrix marks these routes `no` and `store-types.int-spec.ts` proves the three checks. Turning `hidesAddress` off for a type with branches needs step-up and a reason (not `markets.activate`). Withdrawing a document's acceptance is `merchants.manage`.

Home banners (T-CONTENT-001): `banners.manage` belongs to OPS_ADMIN and SUPER_ADMIN, without step-up (content only, audited). It covers the `/admin/markets/:marketId/banner*` and `/admin/banners/*` routes and uploading `HOME_BANNER` pictures. `GET /banners` is public. `banners.int-spec.ts` refuses Finance, Support, a merchant owner and a customer.

Public routes: `POST /payments/webhooks/:providerKey/:configId` (T-PAYMENT-003) is `@Public()` and gated only by the provider signature over the raw body; `payment-webhooks.int-spec.ts` asserts that it is marked public, refuses an unsigned request with 400 (never 401) and stores nothing for a refused one.

Also outside these suites: other public routes, renewing a stale sign-in (`step-up.int-spec.ts`), four-eyes rules (their own module suites), and the content of realtime events.

## Defects found and fixed (session 45b)

1. **Order existence oracle.** Another merchant's order answered 404 `STORE_NOT_FOUND` (read, accept, reject, start preparing, ready, confirm return) while an unknown id answered `ORDER_NOT_FOUND` / `INCIDENT_NOT_FOUND`.
2. **Product pictures stayed the uploader's.** `DELETE /files/:fileId` let a removed or re-scoped member delete the picture on the merchant's product. It now needs a merchant portal session and `catalog.manage` in every branch showing it (`FileRemovalRules`).
3. **Removed members kept live store events.** A member removed from one merchant but still a member elsewhere kept their socket in the former store rooms until reconnecting. `merchant.member_removed` now makes the sockets leave those rooms.
# Payment provider registry

`notifications.templates.read` and `notifications.templates.manage` belong to OPS_ADMIN and SUPER_ADMIN (preview, draft and WhatsApp approval records). `notifications.templates.publish` belongs to SUPER_ADMIN only; publish, archive and rollback also need recent authentication (T-NOTIFY-002, ADR-0037).

`payments.providers.read` and `payments.providers.manage` belong to FINANCE and SUPER_ADMIN. The registry read route requires read. Create, update, route replacement and test connection require manage and recent authentication; every mutation and test is audited.

| `POST /orders/:orderId/amendment/approve`, `/decline` | `ORDERS_OWN` and matching `orders.customer_id` | Customer only; stale or expired proposal is 409 |
| `POST /orders/:orderId/payment/checkout-session`, `GET /orders/:orderId/payment` | `ORDERS_OWN` and matching `orders.customer_id` | Customer only; another customer's order is 404 (T-PAYMENT-001). The browser's success page is never trusted: only provider-confirmed captures change state |
| `POST /merchant/orders/:orderId/unavailable-items` | `MERCHANT_PORTAL`, branch `orders.handle` membership | Merchant of the order's store; PLACED only |
| `GET /merchant/merchants/:merchantId/settlements`, `/:statementId` | `MERCHANT_PORTAL`, membership with `settlements.view` | Merchant OWNER; another merchant is 404; drafts and voided statements are invisible |
| `GET /courier/earnings/statements`, `/:statementId` | `COURIER_WORK`, party = the signed-in courier | Own statements only; another courier's is 404 |
| `GET /admin/settlements/*` | `SETTLEMENTS_READ` (`settlements.read`) | Finance and SUPER_ADMIN |
| `POST /admin/settlements/runs`, `/statements/:statementId/submit`, `/void` | `SETTLEMENTS_PREPARE` (`settlements.prepare`), recent sign-in | Finance and SUPER_ADMIN |
| `POST /admin/settlements/statements/:statementId/approve`, `/return` | `SETTLEMENTS_APPROVE` (`settlements.approve`), recent sign-in | Finance and SUPER_ADMIN; never the submitter (user id in the service, and a CHECK) |
| `POST /admin/settlements/payouts`, `/:payoutId/cancel` | `PAYOUTS_PROPOSE` (`payouts.propose`), recent sign-in | Finance and SUPER_ADMIN; cancelling an approved payout also needs `payouts.approve` |
| `POST /admin/settlements/payouts/:payoutId/approve`, `/reject` | `PAYOUTS_APPROVE` (`payouts.approve`), recent sign-in | Finance and SUPER_ADMIN; never the preparer |
| `POST /admin/settlements/payouts/:payoutId/mark-sent`, `/confirm`, `/report-failed`, `/report-unknown`; `POST /admin/settlements/collections*` | `PAYOUTS_EXECUTE` (`payouts.execute`), recent sign-in | Finance and SUPER_ADMIN; outcome never by the sender, collection never confirmed by its recorder |
| `POST /admin/settlements/destinations*` | `PAYOUT_DESTINATIONS_MANAGE` (`payout_destinations.manage`), recent sign-in | Finance and SUPER_ADMIN; never verified by the proposer |
| `GET /admin/settlements/payout-providers` | `PAYMENTS_PROVIDERS_READ` (`payments.providers.read`) | Never returns a secret |
| `PUT`, `DELETE /admin/settlements/payout-providers/:providerKey/*` | `PAYMENTS_PROVIDERS_MANAGE` (`payments.providers.manage`), recent sign-in | Payout webhook secrets; audited without the secret |
| `GET /admin/ledger/adjustments`, `/:adjustmentId` | `ACCOUNTING_READ` (`accounting.read`) | Finance and SUPER_ADMIN |
| `POST /admin/ledger/adjustments` | `LEDGER_ADJUSTMENTS_PROPOSE` (`ledger.adjustments.propose`), recent sign-in | Finance and SUPER_ADMIN; only templates enabled by the `ledger.adjustments` policy; a reversal never of a settlement or payout posting |
| `POST /admin/ledger/adjustments/:adjustmentId/approve`, `/reject` | `LEDGER_ADJUSTMENTS_APPROVE` (`ledger.adjustments.approve`), recent sign-in | Finance and SUPER_ADMIN; never the proposer (user id in the service and a CHECK) |
| `GET /admin/office-cash/overview`, `/records`, `/:recordId`, `/:recordId/evidence` | `ACCOUNTING_READ` (`accounting.read`) | Finance and SUPER_ADMIN; evidence reads are audited |
| `POST /admin/office-cash/records` | `OFFICE_CASH_RECORD` (`office_cash.record`), recent sign-in | Finance and SUPER_ADMIN; only flows the market enabled; never about oneself |
| `POST /admin/office-cash/records/:recordId/confirm`, `/reject` | `OFFICE_CASH_APPROVE` (`office_cash.approve`), recent sign-in | Finance and SUPER_ADMIN; never the recorder, the courier or the employee (service and CHECK) |
