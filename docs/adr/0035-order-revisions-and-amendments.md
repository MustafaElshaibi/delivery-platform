# ADR-0035: Order revisions and pending amendments

Status: revision and pending amendment paths implemented in T-ORDER-008. D-015 is approved with conditions; D-027 remains open and requires explicit market configuration.

## Context

`orders` and `order_items` are immutable checkout snapshots. The order row lock serializes acceptance, cancellation and expiry. Inventory reservations and the cash obligation are written in the same order transaction. The checkout `computeQuote` function owns the money formula.

## Design

- Record each approved change as an append-only revision with effective line quantities and every recomputed bigint total. Keep the original snapshot intact. Read models project the latest approved revision over it.
- Record an ASK_ME request separately as one pending amendment per order, enforced by a partial unique index. It captures the proposed effective quantities, computed totals, response deadline and expiry action. Approval appends a revision; decline cancels through `OrderLifecycle`.
- Lock the order row first for merchant availability, acceptance, customer response, cancellation and deadline jobs. Compare the D-006 acceptance deadline with PostgreSQL `now()`. Check for an open amendment before accepting.
- Resolve minimum order and cash rounding for the market, then recompute through `computeQuote`. Refuse any payable total above the original confirmed payable. A minimum failure or empty remainder cancels for REMOVE_AND_CONTINUE. Explicit CANCEL_ORDER cancels immediately.
- Apply an approved revision, release removed reservations, adjust only an EXPECTED cash obligation, write history and outbox in one transaction. Refuse online payments until T-PAYMENT-004 can make the adjustment through its refund workflow.
- Current catalog `Product` and `ProductVariant` models have no unit-kind field; quantities represent fixed units or fixed packs. A future weighted kind must be rejected before this workflow.

## Amendment behavior

`ordering.amendments` is a market policy with no default. Admins set `responseSeconds` (30–3600) and `onExpiry` (`CANCEL` or `REMOVE_AND_CONTINUE`). A request snapshots these choices, uses the database clock, and caps its response deadline at the D-006 acceptance deadline. Only one pending amendment is allowed per order. Acceptance returns `AMENDMENT_PENDING`. Approval, decline, amendment timeout and order timeout serialize on the order row. Order timeout marks a pending amendment `EXPIRED` in the same transaction. Decline cancels with `AMENDMENT_DECLINED`; amendment timeout follows the snapshotted action, with minimum and empty-remainder checks applied again.

## Unresolved

D-027 has no approved duration or expiry action; each market must set both explicitly. The original order snapshot does not hold the market cash rounding increment. Revisions use the market's current increment and refuse any result above the original confirmed payable; a later migration should snapshot the increment for exact historical repricing. The same issue applies to a minimum policy changed after placement.

The append-only revision and merchant availability API were implemented in part 2. Part 3 adds the pending-amendment record, customer response API and expiry worker.
