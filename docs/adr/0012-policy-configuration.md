# ADR-0012: Database-backed business policies

- **Status:** Accepted
- **Date:** 2026-11-26 (session 15)
- **Implements:** DC-001 (dynamic administration), DC-004 (change semantics); supports D-008, D-012, D-021, D-006, D-022

**Scopes and precedence were extended by [ADR-0028](0028-policy-scopes.md).**

## Context

Operational and commercial values were read from environment variables (`DISPATCH_*`, `COURIER_CASH_EXPOSURE_LIMIT_MINOR`, `CASH_*`, `ORDER_ACCEPT_*`, `QUOTE_TTL_MINUTES`, `MERCHANT_INVITATION_TTL_HOURS`, `DELIVERY_UNREACHABLE_*`). Changing one needed a redeploy, had no history, and could not differ per market, city, branch or courier. The owner requires every business policy to be managed from the Admin Dashboard (DC-001). Pricing and commission rules already live in versioned tables (`pricing_rules`, `commission_rules`) and stay there.

## Decision

### Storage: one append-only table of policy revisions

- **`policy_revisions`** (owner: configuration):
  - `key`, `scope` (`PLATFORM`, `MARKET`, `CITY`, `STORE`, `COURIER`), and `subject_id` (the market, city, store or courier id; the nil UUID for PLATFORM).
  - One real foreign key per scope (`market_id`, `city_id`, `store_id`, `courier_id`). A CHECK requires exactly the one matching the scope, equal to `subject_id`.
  - `revision`, `value` (JSONB; `null` removes the override), `reason`, `created_by`, `created_at`.
- **Database guards:**
  - `UNIQUE(key, scope, subject_id, revision)`: optimistic concurrency, so a stale write gets `409 POLICY_REVISION_CONFLICT`;
  - an immutability trigger;
  - UPDATE and DELETE revoked from `app_runtime`.

  A rollback is a new revision carrying an old value. History is the table itself, plus an `audit_log` row with the previous and new value, written in the same transaction.
- **PostgreSQL is the only source.** No cache: every decision resolves its policies with one indexed query, inside the caller's transaction where it matters. The cash limit, for example, is read in the locked acceptance transaction, and the API and the worker never disagree. A Redis cache can be added later behind the resolver if measurements justify it.
- **Defaults** are seeded as PLATFORM revision 1 by the migration, so the database holds the full history from day one. Policies without an approved value, such as the cash limit, have no PLATFORM row and no PLATFORM scope.

### Typed registry in code

Each key is defined once in `modules/configuration/domain/policy-registry.ts` with:
- a zod schema, including units and cross-field rules;
- field descriptors for the dashboard (label, unit, range);
- the allowed scopes, the permission needed to change it, and the default.

Writes are validated against the registry. Money values carry their currency and are checked against the subject's market.

Values that must agree with each other are one key, and an override replaces the whole key. For example, the radii `[3000, 5000, 8000]` are one key, and so are the acceptance timeout and its reminder. A key is therefore always validated on its own, and a parent change can never make a child override inconsistent.

### Resolution

The most specific scope that the key allows wins: **COURIER > STORE > CITY > MARKET > PLATFORM**.
- The caller passes the context it already knows: market, city, store, courier.
- The latest revision per subject counts. A `null` value at a level means "inherit".
- The registry default is used only when no row exists at all.

### Permissions

- `policies.read`: Support, Operations, Finance, SUPER_ADMIN.
- `policies.operations.manage`: Operations and SUPER_ADMIN. Covers dispatch, orders, customers, couriers' operational rules and invitations.
- `policies.finance.manage`: Finance and SUPER_ADMIN. Covers cash limits, and later payouts and compensation.

Merchants get no policy access until a merchant-editable policy is explicitly defined. Every change needs a reason.

**Recent authentication for sensitive changes is not implemented yet.** No re-authentication mechanism exists. It is a recorded gap (T-AUTH-020), not a claim.

## Audit of business settings (session 15)

| Setting (before) | Where it lived | Now |
|---|---|---|
| `DISPATCH_RADII_METERS`, `DISPATCH_MAX_RADIUS_METERS` | env | `dispatch.radii` (PLATFORM/MARKET/CITY/STORE), default 3000, 5000, 8000 m |
| `DISPATCH_OFFER_TTL_SECONDS`, `DISPATCH_LOCATION_MAX_AGE_SECONDS`, `COURIER_ARRIVAL_ESTIMATE_MINUTES` | env | `dispatch.timing` (same scopes): offer 45 s, location 120 s, lead time 10 min |
| `DISPATCH_ESCALATE_AFTER_OFFERS/MINUTES` | env | `dispatch.escalation` (PLATFORM/MARKET/CITY): 5 offers, 5 min |
| `COURIER_CASH_EXPOSURE_LIMIT_MINOR` | env (unset = not enforced) | `courier.cash_limit` (MARKET/COURIER, Finance); no default, so cash deliveries need a limit |
| `CASH_ACTIVE_ORDERS_NEW/ESTABLISHED`, `CASH_ESTABLISHED_MIN_COMPLETED_ORDERS` | env | `customer.cash_orders` (PLATFORM/MARKET): 1, 2, after 5 completed orders, minimum account age 0 days |
| `ORDER_ACCEPT_TIMEOUT_MINUTES`, `ORDER_ACCEPT_REMINDER_MINUTES` | env | `order.acceptance` (PLATFORM/MARKET/CITY/STORE): 8 and 3 min |
| `QUOTE_TTL_MINUTES` | env | `checkout.quote` (PLATFORM/MARKET): 5 min |
| `MERCHANT_INVITATION_TTL_HOURS` | env (72) | `merchant.invitation` (PLATFORM): **24 h** (D-022) |
| `DELIVERY_UNREACHABLE_MIN_CONTACT_ATTEMPTS/WAIT_MINUTES` | env | `delivery.unreachable` (PLATFORM/MARKET): 2 attempts, 10 min |
| Delivery fees, commissions | DB (`pricing_rules`, `commission_rules`), admin API | Unchanged (versioned rules) |
| Market currency, cash rounding; cities; service areas; store prep time, minimum order, delivery mode | DB, admin API and pages | Unchanged |

**Stays in the environment (infrastructure):**
- ports, database and Redis URLs, keys and secrets;
- outbox and sweep intervals, rate limits;
- JWT settings, Swagger;
- session lifetimes and the admin MFA requirement. These are security floors (D-002c); moving them is a separate decision.
- `OTP_PROVIDER`, until the provider registry exists (D-019 slice).

**Still to move in later slices:**
- payment method availability and providers (D-018a);
- SMS and OTP providers (D-019);
- maps providers (D-020);
- courier payouts (D-011);
- settlement and remittance schedules;
- cancellation and compensation policies;
- PIN enforcement (D-025);
- no-show review thresholds.

## When a change applies (DC-004)

| Key | A change affects | Never changes |
|---|---|---|
| `dispatch.radii`, `dispatch.escalation` | the next search step of every searching delivery | an assigned courier |
| `dispatch.timing` | offers created after it; dispatch times of deliveries created after it | existing offers' `expires_at`; existing deliveries' `dispatch_at` |
| `courier.cash_limit` | the next acceptance or assignment | custody already held |
| `customer.cash_orders` | the next order placement | existing orders |
| `order.acceptance` | orders placed after it | existing deadlines (stored on the order) |
| `checkout.quote` | quotes created after it | existing quotes' expiry |
| `customer.no_show_review` | the next order placement (PLATFORM, Operations; 2 in 30 days) | placed orders |
| `payment.methods` | quotes and confirmations after it (PLATFORM/COUNTRY/MARKET, Finance; cash on delivery on by default) | placed orders |
| `merchant.invitation` | invitations created after it | existing invitations' expiry |
| `delivery.unreachable` | the next failure report | reported incidents |

## Consequences

- Changes are live at once, auditable, scoped and reversible without a deploy.
- Tests and development set policies through the same API or service instead of environment variables.
- A wrong value is bounded by the schema ranges. Invariants (authorization, database guards, ledger balance, OTP security, one market per order) are not policies and cannot be switched off.

## Scheduled changes (T-CONFIG-004, 2026-12-06)

- Only financial policies marked `schedulable` in the registry can be dated in the future. Pricing, commission and payout rules keep their own `valid_from`.
- The table stays append-only: a scheduled change is a revision with `effective_from`; cancelling it is a later revision with `cancels_revision`. Both use the same revision counter, so the unique key also settles concurrent scheduling and cancelling.
- **No job activates anything.** Per subject, the value in effect at T is the non-cancelled revision that took effect last (`effective_from`, or `created_at` for an immediate one; then the revision number), with `effective_from <= T`. The boundary is inclusive. T is the database's `now()`, so one transaction sees one instant.
- Consequence: a scheduled change replaces any immediate change made at that scope before its date. The dashboard shows pending changes beside the current value; cancel one that is no longer wanted. Removing an override today does not remove a pending change.
- A change can be cancelled only before it takes effect (service check and database trigger). A cancellation committed within moments of the boundary may be seen only after readers have used the scheduled value.
- No maximum horizon is set.
