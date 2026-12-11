# T-REQ-003 findings (2026-12-11)

Docs reconciled: `docs/order-lifecycle.md`, `docs/delivery-lifecycle.md`. No code changed. Tests were not run.

## Code gaps (not fixed; each is pending other work or an owner decision)

1. **No online order path.** The quote refuses `ONLINE` (`apps/api/src/modules/pricing/application/quote.service.ts:123`) and orders are always created `PLACED` (`apps/api/src/modules/ordering/application/order.service.ts:~285`). `AWAITING_PAYMENT`, payment-window expiry and late payment events are therefore not built (T-PAYMENT-\*). The "late capture never reopens the order" invariant cannot be verified in code yet. The structural guard exists: `orders_guard` (`prisma/migrations/20261125174644_orders_payments/migration.sql:231`) has no edge out of a terminal state.
2. **Reservation `ACTIVE → EXPIRED` is never set.** `close()` has no EXPIRED branch (`apps/api/src/modules/inventory/application/inventory.service.ts:261-286`) and `clearDeadline` (`:194`) has no caller. Both wait on gap 1.
3. **No DB status guard on `inventory_reservations`.** Only CHECKs (`prisma/migrations/20261125143148_catalog_inventory/migration.sql:226-237`) and immutable movements protect it. Proposed fix: a trigger like `orders_guard`, in a new migration after `20261214100000`.
4. **Settlement and payout machines (order-lifecycle §5) have no schema models.** T-SETTLEMENT-\*. The doc now marks §5 as designed, not built.
5. **D-027: ASK_ME implements an unapproved precedence.** The amendment deadline is capped at the acceptance deadline and order expiry wins (`apps/api/src/modules/ordering/application/order-revisions.ts:~420-470`, `order-lifecycle.ts:~89-102`). Needs owner confirmation.
6. **Online orders refused in two places until refunds exist:** staff cancel (`apps/api/src/modules/ordering/application/staff-orders.ts:328`, `ONLINE_CANCELLATION_UNSUPPORTED`) and revisions (`order-revisions.ts:81`, `ONLINE_REVISION_UNSUPPORTED`, T-PAYMENT-004).

## Missing tests (none written)

| Invariant | Status |
|---|---|
| Courier offer accept racing offer TTL | **Missing.** `apps/api/test/integration/dispatch.int-spec.ts:309` only covers retry after expiry |
| Reservations RELEASED on D-015 minimum-not-met, nothing-remains, decline, amendment timeout | **Missing.** `order-revisions.int-spec.ts:218`, `:359`, `:409` assert no reservation or stock state |
| `orders_guard` rejects terminal → X under the runtime role | **Missing.** Only the domain unit test `apps/api/src/modules/ordering/domain/order-state.spec.ts:61` |
| Late events on a terminal order (expiry job on an accepted or cancelled order, late amendment response → 409) | **Missing** as explicit tests |
| Customer cancel racing merchant accept | **Missing** |
| Reservation `ACTIVE → EXPIRED` | Not built, so not testable |
| Cancel racing pickup | Covered: `staff-orders.int-spec.ts:290` |
| Accept racing acceptance expiry | Covered: `order-lifecycle.int-spec.ts:382` |
| Reservations released on reject, expiry, customer cancel, staff cancel | Covered: `order-lifecycle.int-spec.ts:145,330,351`, `staff-orders.int-spec.ts:117,176` |

## Suggested TASKS.md text

> **T-REQ-003: DONE.** `order-lifecycle.md` and `delivery-lifecycle.md` reconciled with the code, DB guards and D-005 to D-010, D-015 and D-035, then marked APPROVED (2026-12-11, commit `b95dcce`). Still open: D-027 (ASK_ME implemented conservatively), the online order path and reservation `EXPIRED` (T-PAYMENT-\*), settlements/payouts (T-SETTLEMENT-\*). Test gaps recorded in `docs/sessions/2026-12-11-t-req-003-findings.md`: offer-TTL race, reservation release on D-015 and amendment cancels, an `orders_guard` terminal test, late events on terminal orders, customer-cancel vs accept race. Possible follow-up: a status-guard trigger on `inventory_reservations`.
