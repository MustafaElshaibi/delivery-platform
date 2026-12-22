# Requirements traceability

Maps requirements and the plan §25 acceptance criteria to tasks and evidence. A row is "Evidenced" only when a test or operational proof exists.

## Approved amendments (session 10)

The original plan is unchanged; these approved decisions amend it. Each row names where the rule is specified and which tasks implement it.

| Decision | Specified in | Tasks |
|---|---|---|
| D-003a money rules | `docs/pricing-and-inventory.md` | T-PRICING-001 |
| D-004 markets | `docs/open-decisions.md`, ADR-0011 | T-MARKET-001, T-GEO-001 |
| D-005 state machines, D-006 deadlines, D-007 cancellation | `docs/order-lifecycle.md` | T-ORDER-001, T-ORDER-005, T-ORDER-006 |
| D-008 dispatch, D-009 failure, D-025 PIN | `docs/delivery-lifecycle.md` | T-DELIVERY-003 to 009 |
| D-010 inventory, D-015 partial fulfilment | `docs/pricing-and-inventory.md` | T-INVENTORY-001/002, T-ORDER-008 |
| D-011 pricing model, D-012 custody, D-017b payouts | `docs/payments-and-settlements.md` | T-PRICING-003, T-PAY-CASH-*, T-SETTLEMENT-* |
| D-021 cash abuse limits | `docs/order-lifecycle.md` | T-ORDER-009 |
| D-022 onboarding | ADR-0011 | T-MERCHANT-001 to 005, T-AUTH-006, T-DELIVERY-001 |
| D-023 retention | `docs/security.md` | T-OPS-006, T-DELIVERY-002 |
| D-002b/c identity | `docs/open-decisions.md` | T-AUTH-017, T-SEC-005 |
| D-024 backups | `docs/open-decisions.md` | T-OPS-004 |
| DC-001 business policies, DC-004 change semantics (session 15) | ADR-0012, `docs/open-decisions.md` | T-CONFIG-001…004, T-PAY-CASH-004 |
| DC-002 application-scoped sessions (session 15) | `docs/identity-and-access.md` | T-AUTH-021 |
| DC-003 market isolation (session 15) | `docs/open-decisions.md` | T-GEO-006, T-GEO-012 |
| D-004 launch in Aden and expansion (session 15) | `docs/open-decisions.md` | T-GEO-005, T-GEO-007 |
| D-018a, D-019, D-020 providers (session 15) | `docs/open-decisions.md` | T-PAYMENT-006/007, T-NOTIFY-007, T-AUTH-016, T-MAPS-001 |

## Plan §25: MVP acceptance checklist

Refreshed on 2026-12-22 from the specs in the repository; no test was run for this refresh. Specs are under `apps/api/test/integration` unless a path is given. The last recorded full local gate is [session 54](sessions/2026-12-22-session-54.md) (integration 78 files, admin Playwright 27/27; merchant web and Flutter suites not run). Specs added after it, including the merchant-courier ones, have no full-gate run recorded here.

"Evidenced" means a named test proves the behaviour. It is not a sign-off for production.

| # | Acceptance criterion (plan §25) | Tasks | Evidence | Status |
|---|---|---|---|---|
| 1 | Login, logout and session revocation work per the identity policy | T-AUTH-002, T-AUTH-005 | `identity.int-spec.ts` (refresh reuse revokes the session, logout revokes at once, password reset revokes all sessions) | Evidenced |
| 2 | Users cannot read or modify resources they don't own | T-SEC-001, T-AUTH-006 | `authorization-routes.int-spec.ts` (every route against each persona), `authorization-ownership.int-spec.ts`; coverage and limits in [`authorization.md`](authorization.md) | Evidenced |
| 3 | Customer sees an available store and its products in the service area | T-GEO-001, T-CATALOG-004 | `browse.int-spec.ts`, `store-coverage.int-spec.ts`; `apps/customer-mobile/test/shop_test.dart` | Evidenced |
| 4 | Server recomputes prices and ignores client totals | T-PRICING-002, T-ORDER-002 | `cart-quote.int-spec.ts` (confirming re-prices; a change or expiry gives `QUOTE_CHANGED`), `orders.int-spec.ts` (changed price) | Evidenced |
| 5 | Order items are independent snapshots | T-ORDER-002 | `orders.int-spec.ts` (snapshot written; PostgreSQL keeps it immutable) | Evidenced |
| 6 | No duplicate order for the same key | T-FOUND-016, T-ORDER-002 | `orders.int-spec.ts` (a retry replays, a different body is refused) | Evidenced |
| 7 | Inventory never double-reserved under concurrency | T-INVENTORY-002, T-SEC-002 | `orders.int-spec.ts` (the last unit goes to one order), `catalog-inventory.int-spec.ts` | Evidenced |
| 8 | Merchant accepts or rejects per state rules | T-ORDER-007 | `order-lifecycle.int-spec.ts` (accept, reject, stale screens, accept racing expiry) | Evidenced |
| 9 | Courier cannot accept an expired offer or one taken by another courier | T-DELIVERY-004, T-SEC-003 | `dispatch.int-spec.ts` (late accept refused; one winner among parallel accepts) | Evidenced |
| 10 | Delivery completes with clear history | T-DELIVERY-005 | `courier-flow.int-spec.ts` (offer to delivered), `deliveries.int-spec.ts` (approved edges and history in PostgreSQL) | Evidenced |
| 11 | Order state survives a WebSocket drop and is recoverable over REST | T-RT-002, T-MOBILE-004 | `realtime.int-spec.ts`; reconnect resync widget tests `live_order_test.dart` (customer) and `live_test.dart` (courier), against a fake API | Evidenced (no device test) |
| 12 | Push or email failure never fails the order | T-NOTIFY-003 | `push.int-spec.ts` (order stays `ACCEPTED` when push fails; fake provider), `transactional-email.int-spec.ts`, `outbox.int-spec.ts` | Evidenced (fake providers) |
| 13 | Payment webhook is verified and never processed twice | T-PAYMENT-003 | `payment-webhooks.int-spec.ts` (bad signature; 50 concurrent copies apply once), `stripe-webhooks.int-spec.ts` | Evidenced (test providers only) |
| 14 | Payments, cash and settlements reconcile | T-SETTLEMENT-003, T-SETTLEMENT-004 | `cash-postings.int-spec.ts`, `cash-reconciliation.int-spec.ts`, `settlement-statements.int-spec.ts` (invariant; lines equal claimed entries), `settlement-payouts.int-spec.ts`, `payment-reconciliation.int-spec.ts` | Evidenced in tests; no nightly ledger reconciliation job and no real provider |
| 15 | Sensitive financial and admin changes are audited | T-AUTH-007 | Append-only audit trail (`platform-data.int-spec.ts`); audit rows asserted in `cash-reconciliation`, `cash-refunds`, `compensation`, `ledger-adjustments`, `policies` and `staff-orders` specs | Partial: not every sensitive action has an audit assertion (none in `settlement-payouts.int-spec.ts`) |
| 16 | Backups exist and a restore succeeded | T-OPS-004 | `deploy/backup/drill.sh`: a local drill on one machine (session 31) | Partial: no off-site store and no production drill |
| 17 | Critical API, integration and E2E tests pass in CI | T-FOUND-013, T-E2E-001 | Last recorded green CI: session 37 (run 47567993273). GitHub Actions is blocked by billing since; later work passed a local gate (latest: [session 54](sessions/2026-12-22-session-54.md)) | Not met for the current code |
| 18 | Monitoring of API errors, queues and integrations | T-OPS-001, T-OPS-002 | `telemetry.int-spec.ts`, `readiness.int-spec.ts`, failed-jobs page (`failed-jobs.int-spec.ts`) | Partial: no dashboards, alerts or production export |
| 19 | Support procedures for cancellation, failure and refund | T-OPS-008 | Screens and behaviour: `staff-orders.int-spec.ts`, `incidents.int-spec.ts`, `compensation.int-spec.ts`, `cash-refunds.int-spec.ts`, `online-refunds.int-spec.ts` (both also cover the order's refund read). Procedures: [`support-procedures.md`](runbooks/support-procedures.md) | Partial: not walked through by staff; contacts not filled; refund and payment case screens added (T-WEB-016; `refunds.spec.ts` passed 3/3 before the order card changes, not yet rerun) |
| 20 | Courier app tested on a real device across network loss | T-MOBILE-006 | Sessions 19–23 ran the apps on an Android 14 phone; network loss is covered only by `apps/courier-mobile/test/jobs_test.dart` and `live_test.dart` | Not met: no recorded network-loss run on a device |

## Functional requirements to tasks

| Req | Tasks |
|---|---|
| FR-01 | T-AUTH-001 to 003, T-AUTH-008, T-USER-001, T-MOBILE-002 |
| FR-02 | T-GEO-001, T-CATALOG-004, T-MOBILE-003 |
| FR-03 | T-MERCHANT-001 to 003, T-WEB-006 |
| FR-04 | T-CATALOG-001 to 003, T-INVENTORY-001, T-WEB-004 |
| FR-05 | T-CART-001, T-PRICING-001 to 003, T-ORDER-002 |
| FR-06 | T-PAYMENT-001 to 005 |
| FR-07 | T-ORDER-001, T-ORDER-004 to 008, T-WEB-002 |
| FR-08 | T-DELIVERY-001, T-DELIVERY-003, T-DELIVERY-004, T-DELIVERY-008 |
| FR-09 | T-DELIVERY-002, T-DELIVERY-005, T-MOBILE-007 |
| FR-10 | T-WEB-001 to 009 |
| FR-11 | T-NOTIFY-001 to 006, T-FOUND-009 |
| FR-12 | T-AUTH-007, T-SETTLEMENT-001 to 005 |
| FR-13 | T-FOUND-014, T-SEC-*, T-E2E-001 |
| FR-14 | T-ORDER-005, T-SUPPORT-001 |
| FR-15 | T-DELIVERY-001 to 007, T-MOBILE-005 to 007 |
| FR-16 | T-AUTH-004, T-AUTH-006 |
| FR-17 | T-REVIEW-001, T-SUPPORT-001 |
| FR-18 | T-DELIVERY-008, T-WEB-007 |
| FR-19 | T-SETTLEMENT-003, T-WEB-008 |
| NFR-01 to 09 | T-FOUND-001 to 020 |
| NFR-10 to 12 | T-OPS-001 to 007 |
