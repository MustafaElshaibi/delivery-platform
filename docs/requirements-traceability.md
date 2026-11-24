# Requirements traceability

Maps requirements and the plan §25 acceptance criteria to tasks and evidence. A row is "Evidenced" only when a test or operational proof exists.

## Plan §25: MVP acceptance checklist

| # | Acceptance criterion (plan §25) | Tasks | Evidence | Status |
|---|---|---|---|---|
| 1 | Login, logout and session revocation work per the identity policy | T-AUTH-002, T-AUTH-005 | `identity.int-spec.ts`: login, logout, refresh rotation and reuse, suspension take effect on the next request | **Evidenced (API)**. The web BFF and mobile clients are still pending. |
| 2 | Users cannot read or modify resources they don't own | T-SEC-001, T-AUTH-006 | Identity routes: own sessions only, customer → admin returns 403, escalation blocked (`identity.int-spec.ts`) | Partial: resource modules are not built yet |
| 3 | Customer sees an available store and its products in the service area | T-GEO-001, T-CATALOG-004 | – | Blocked |
| 4 | Server recomputes prices and ignores client totals | T-PRICING-002, T-ORDER-002 | Validation already rejects unknown body fields (e2e) | Partial foundation |
| 5 | Order items are independent snapshots | T-ORDER-002 | – | Blocked |
| 6 | No duplicate order for the same key | T-FOUND-016, T-ORDER-002 | `platform-data.int-spec.ts` idempotency suite | Service evidenced; HTTP pending |
| 7 | Inventory never double-reserved under concurrency | T-INVENTORY-002, T-SEC-002 | – | Blocked |
| 8 | Merchant accepts or rejects per state rules | T-ORDER-007 | – | Blocked |
| 9 | Courier cannot accept an expired offer or one taken by another courier | T-DELIVERY-004, T-SEC-003 | – | Blocked |
| 10 | Delivery completes with clear history | T-DELIVERY-005 | – | Blocked |
| 11 | Order state survives a WebSocket drop and is recoverable over REST | T-RT-002, T-MOBILE-004 | – | Blocked |
| 12 | Push or email failure never fails the order | T-NOTIFY-003 | `outbox.int-spec.ts`, `platform-data.int-spec.ts` (handler failure isolated and retried) | Foundation evidenced |
| 13 | Payment webhook is verified and never processed twice | T-PAYMENT-003 | – | Blocked |
| 14 | Payments, cash and settlements reconcile | T-SETTLEMENT-003, T-SETTLEMENT-004 | – | Blocked |
| 15 | Sensitive financial and admin changes are audited | T-AUTH-007 | Append-only audit trigger (`platform-data.int-spec.ts`) | Foundation evidenced |
| 16 | Backups exist and a restore succeeded | T-OPS-004 | – | Blocked (D-024) |
| 17 | Critical API, integration and E2E tests pass in CI | T-FOUND-013, T-E2E-001 | Workflow includes API unit, e2e and integration tests, plus admin-web Vitest and Playwright. All are green locally; not yet run on GitHub. | Partial |
| 18 | Monitoring of API errors, queues and integrations | T-OPS-001, T-OPS-002 | Readiness endpoint | Partial |
| 19 | Support procedures for cancellation, failure and refund | T-OPS-008 | – | Blocked |
| 20 | Courier app tested on a real device across network loss | T-MOBILE-006 | – | Blocked (Flutter SDK) |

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
