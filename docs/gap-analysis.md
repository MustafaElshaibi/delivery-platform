# Gap analysis against the session-28 decisions

_Written in session 28 (2026-11-29) from the code and schema at commit `6dd9417`. Each line says what was inspected; nothing here is claimed from memory. Task IDs are in [`TASKS.md`](../TASKS.md); decisions are in [`open-decisions.md`](open-decisions.md) ("Decisions approved 2026-11-29 (session 28)")._

**Status words:**
- **Done:** implemented and verified by tests.
- **Partial:** some of the decision is built.
- **Missing:** nothing is built.
- **Blocked:** needs an owner action or an external account.

## 1. Dynamic configuration (DC-001, ADR-0012)

| Item | Status | Evidence and gap |
|---|---|---|
| Policy system | **Done** | `policy_revisions` and `configuration/domain/policy-registry.ts`. 12 typed keys with units, ranges, defaults, permissions, revisions, reasons, optimistic concurrency and rollback by new revision. Admin **Policies** page. |
| Scopes | **Done, in review** | COUNTRY, REGION, SERVICE_AREA and MERCHANT added (T-CONFIG-005, ADR-0028). ZONE is read as the service area; owner question in `open-decisions.md`. |
| Effective dates | **Done** | Pricing and payout rules have `valid_from`; financial policies can be scheduled (`effectiveFrom`, T-CONFIG-004). Others apply on save. |
| Policies not yet in the system | **Partial** | Payment methods per market done (cash on delivery) and no-show review done (session 38). Missing: compensation, remittance schedules beyond the due-after hours, retention, branding, provider routing (T-CONFIG-003, T-OPS-006, T-BRAND-001, T-NOTIFY-007, T-GEO-010). |
| Business values in the environment | **OK** | `env.ts` holds infrastructure and security floors only: session lifetimes, sweep intervals, secrets, `OTP_PROVIDER`. One exception: `DEFAULT_PHONE_REGION` (T-GEO-009). |
| Business values hard-coded | **OK** | Numeric constants in `modules/*` are technical or security limits: page sizes, cart lines, polygon size, location plausibility, the 10^15 money cap, 20 addresses. **Gap:** the PIN length (4) and the default validity (120 min) conflict with D-025 as updated (T-DELIVERY-013). |

## 2. Commercial and financial policy (D-011, D-012)

| Item | Status | Evidence and gap |
|---|---|---|
| Commission | **Partial** | `CommissionStrategy` PERCENTAGE or FIXED. `PricingScope` STORE, MERCHANT, SERVICE_AREA, CITY, MARKET; versioned, immutable. **Missing:** by business category, promotional rules, and an effective-rule inspection page for Finance (T-PRICING-004). |
| Delivery fees | **Partial** | Fixed fee per scope; a service area acts as the destination zone. **Missing:** origin-to-destination zone pricing, distance strategies, minimum order per scope beyond the branch setting (T-PRICING-005). |
| Courier pay | **Partial** | `PayoutStrategy` FIXED and BASE_PLUS_DISTANCE; zone > city > market (ADR-0016); snapshot at acceptance. **Missing:** waiting time, failed delivery, return trip, bonuses, adjustments (T-DELIVERY-012). |
| Cash exposure | **Partial** | Market default plus courier override enforced atomically in assignment (ADR-0017); daily reconciliation and four-eyes review. **Missing:** the full exposure breakdown in Finance (T-WEB-015). |
| Compensation and incidents | **Partial** | 8 D-009 incident causes, custody, support resolution, D-007 cancellation record with `compensation_review`. **Missing:** compensation strategies, incident categories beyond D-009, adjustments in the ledger (T-DELIVERY-014). |
| Accounting | **Partial** | Double-entry ledger with database invariants; cash, payout and custody postings (development rules). **Missing:** completed chart of accounts, trial balance, statements, CSV exports, review package (T-SETTLEMENT-004/005/006). |

## 3. Geography, checkout and identity data

| Item | Status | Evidence and gap |
|---|---|---|
| Market isolation (DC-003) | **Partial** | `T-GEO-006` done: deterministic resolution, market on the cart and quote. Session 30 added address-to-market binding, revalidation prompts and the explicit choice in the customer app (T-GEO-012). |
| Branch coverage | **Done (session 29)** | Explicit per branch: city-wide with exclusions or selected areas, optional distance limit; applied in browse, quote, checkout and order creation (T-GEO-008). |
| Country and market activation | **Done (session 28)** | `markets.activate` (SUPER_ADMIN) with a reason, own audit actions, readiness now includes a verification provider (T-GEO-011). |
| Phones | **Partial** | E.164 through `libphonenumber-js`, but parsing uses `DEFAULT_PHONE_REGION` in 9 places and no client offers a country choice (T-GEO-009). |
| Addresses | **Missing** | `addresses` has free-text `details`, notes, contact and coordinates; no country-aware typed fields (T-GEO-009). |

## 4. Delivery PIN (D-025, updated)

| Item | Status | Evidence and gap |
|---|---|---|
| Mechanism | **Done** | HMAC storage, issued on request, attempt counting in its own transaction, support fallback (ADR-0018). |
| Defaults and rules | **Gap, fixed in session 28** | 4 digits, 120 minutes, no re-issue limit, only a cash-threshold risk rule (T-DELIVERY-013). |

## 5. Branding, storage, providers

| Item | Status | Evidence and gap |
|---|---|---|
| Wassel branding | **Partial (session 28)** | Branding policy, public endpoint and admin page done (T-BRAND-001). Apps and portals do not read it yet; app names are still placeholders (T-BRAND-002, T-BRAND-003). |
| Object storage (SeaweedFS; the owner replaced MinIO, session 28) | **Done (session 28)** | ADR-0022: S3 port and adapter, checked uploads, public and private buckets, cleanup, deployment. Not yet: image re-encoding, malware scanning, quotas. Earlier text: **Missing** | No storage module or SDK; `compose.yaml` runs PostgreSQL and Redis only. Blocks product images, documents and incident evidence (T-STORAGE-001, T-CATALOG-003). |
| Email | **Missing** | No email adapter. Codes go through the development OTP sink only (T-NOTIFY-004). |
| SMS and WhatsApp | **Missing** | Provider routing exists with a development adapter only (ADR-0026); no real provider (T-NOTIFY-007, T-AUTH-016). |
| Payment providers | **Missing** | Cash only; no registry or Stripe adapter (T-PAYMENT-006/007). |
| Maps | **Partial** | PostGIS service areas, straight-line distance, map provider policy and capability ports (T-GEO-010, T-MAPS-001); no production provider adapter or verified road routing (D-020). |

## 6. Deployment, backups, retention

| Item | Status | Evidence and gap |
|---|---|---|
| Containers and topologies | **Done locally (session 28)** | `deploy/` Compose for topologies A and B, Caddy, console images on srvx (T-OPS-010, ADR-0021). Not yet on a real VPS. |
| Backups | **Partial** | Tooling, runbook and a local restore drill (session 31, ADR-0024). Not yet: real off-site target, alert delivery, production drill (T-OPS-004). |
| Retention | **Missing** | No retention jobs or admin section (T-OPS-006). |

## 7. Applications

- **Admin web and merchant web:** real screens on the real API (see PROGRESS); no placeholder pages were found in the routes.
- **Customer and courier apps:** real flows. Branding, country choice for phones, and typed addresses are missing.

## Confirmed defects or inconsistencies

1. **Market and country activation by Operations:** contradicted D-004/D-017c as decided in session 28. **Fixed in session 28** (T-GEO-011).
2. **PIN defaults:** contradict D-025 as updated (fixed in session 28, T-DELIVERY-013).
3. **TASKS.md summary table:** counted 161 tasks while the rows held 165. It is regenerated from the rows in session 28.
