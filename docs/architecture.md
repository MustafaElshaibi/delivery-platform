# Architecture

> Status legend: **[Implemented]**, **[Planned]**, or **[Pending decision D-xxx]**.
> Source: plan §4, §6, §7, §8. Review: [`technical-review.md`](technical-review.md).

## 1. System context

```mermaid
flowchart TB
  subgraph Clients["Untrusted clients"]
    C[Customer app<br/>Flutter] ; K[Courier app<br/>Flutter]
    MW[Merchant web<br/>TanStack Start BFF] ; AW[Admin web<br/>TanStack Start BFF]
  end
  subgraph Backend["apps/api — one codebase, two processes"]
    API[HTTP API process<br/>main.ts]:::impl
    WRK[Worker process<br/>worker.main.ts]:::impl
  end
  PG[(PostgreSQL 18 + PostGIS<br/>source of truth)]:::impl
  RD[(Redis 8<br/>BullMQ, cache, socket adapter)]:::impl
  OBJ[(S3-compatible storage)]
  EXT[Email / SMS / Push / Payment / Maps<br/>provider adapters]

  C & K -->|REST + Socket.IO| API
  MW & AW -->|BFF → REST| API
  API --> PG
  API --> RD
  WRK --> PG
  WRK <--> RD
  WRK --> EXT
  API --> OBJ
  classDef impl fill:#d4f7d4,stroke:#2a7a2a
```

The components shaded green are implemented as of Phase 1. The rest are planned.

## 2. Processes

| Process | Entrypoint | Responsibilities | Status |
|---|---|---|---|
| API | `src/main.ts` → `AppModule` | REST `/api/v1`, Swagger in non-production environments, health checks, and the Socket.IO gateway from Phase 5 | [Implemented: platform only] |
| Worker | `src/worker.main.ts` → `WorkerModule` | Outbox relay, BullMQ consumers, and scheduled jobs (expiry sweepers, retention). No public HTTP. | [Implemented: relay + consumer] |
| Migrations | Docker `migrate` target → `prisma migrate deploy` | Deliberate deploy step, not run at startup | [Implemented] |

Both processes come from the same Docker image and differ only in their start command.

## 3. Backend internal structure

```text
apps/api/src/
├── main.ts, worker.main.ts, app.module.ts, worker.module.ts, openapi.export.ts
├── config/            env schema (zod), ConfigModule (APP_ENV token), .env loader
├── common/errors/     DomainError (framework-free)
├── platform/          cross-cutting infrastructure, exported via PlatformModule (@Global)
│   ├── http/          configureApp, envelopes, exception filter, validation, request-id, OpenAPI helpers
│   ├── logging/       nestjs-pino with redaction
│   ├── database/      PrismaService (adapter-pg), TransactionClient type
│   ├── redis/         RedisService, URL → options
│   ├── messaging/     OutboxWriter, OutboxRelayService, publisher, consumer, ProcessedMessages, registry
│   ├── idempotency/   IdempotencyService, request hashing
│   ├── audit/         AuditLogService (append-only)
│   └── health/        live/ready controller
├── generated/prisma/  Prisma client (git-ignored, regenerated on build)
└── modules/           business modules — [Planned], one folder per module below
```

**Layering inside a module** (plan §6.1–6.3). Create only the layers the module actually needs.

```text
Presentation (controllers, DTOs, gateways) → Application (use cases, ports) → Domain (rules, states, errors)
Infrastructure (Prisma repositories, provider adapters) implements Application ports
```

## 4. Business modules: responsibilities, data ownership, contracts

Each module owns its tables. Other modules are meant to use its public contract file, not its repositories or tables. Some capabilities are folded into a host module where a separate module would add no value. Events are outbox rows named after their subject (`order.*`, `delivery.*`, `payment.*`, `refund.*`, `settlement.*`, `payout.*`, `identity.*`, `support.*`; see [background-jobs.md](background-jobs.md)).

| Module | Responsibilities | Owns tables | Public contract |
|---|---|---|---|
| **identity** | Users, credentials, sessions, codes, roles, suspension | `users`, `user_roles`, `user_sessions`, `refresh_tokens`, `verification_challenges`, `mfa_recovery_codes` | `identity.public.ts` |
| **customers** | Addresses | `addresses` | `customers.public.ts` |
| **geo** | Countries, regions, currencies, markets, cities, service areas | `countries`, `regions`, `currencies`, `markets`, `cities`, `service_areas` | `geo.public.ts` |
| **merchants** | Merchants, branches, hours, coverage, memberships, invitations, documents | `merchants`, `stores`, `store_hours`, `store_closures`, `store_coverage_areas`, `merchant_members`, `merchant_member_stores`, `merchant_invitations`, `merchant_documents` | `merchants.public.ts` |
| **catalog** | Categories, products, variants, options | `categories`, `products`, `product_variants`, `product_option_groups`, `product_options` | `catalog.public.ts` |
| **inventory** | Stock, movements, reservations | `inventory_items`, `inventory_movements`, `inventory_reservations` | `inventory.public.ts` |
| **pricing** | Delivery-fee and commission rules, quotes | `pricing_rules`, `commission_rules`, `price_quotes` | `pricing.public.ts`, `quote.public.ts` |
| **ordering** | Carts, orders, snapshots, history, cancellations, revisions, amendments | `carts`, `cart_items`, `orders`, `order_items`, `order_item_options`, `order_status_history`, `order_cancellations`, `order_revisions`, `order_amendments`, `cash_block_lifts` | `ordering.public.ts` |
| **delivery** | Couriers, dispatch, deliveries, proof of handover, incidents, courier pay | `courier_profiles`, `courier_profile_stores`, `merchant_courier_nominations`, `courier_locations`, `courier_location_pings`, `deliveries`, `delivery_assignments`, `delivery_offers`, `delivery_status_history`, `delivery_confirmations`, `delivery_messages`, `delivery_incidents`, `delivery_custody_transfers`, `delivery_fee_ownership_changes`, `compensation_proposals`, `courier_payout_rules`, `courier_addition_rules`, `courier_pay_additions` | `delivery.public.ts` |
| **payments** | Cash and online payments, providers, webhooks, refunds, reconciliation, courier cash | `payments`, `payment_attempts`, `payment_transitions`, `payment_webhook_events`, `payment_reconciliation_cases`, `payment_provider_configs`, `payment_provider_routes`, `refunds`, `refund_requests`, `refund_disbursements`, `cash_discrepancies`, `courier_cash_handovers`, `courier_cash_reconciliations` | `payments.public.ts` |
| **ledger** | Double-entry ledger, posting rules, adjustments, accounting reports | `ledger_accounts`, `ledger_transactions`, `ledger_entries`, `ledger_adjustments` | `ledger.public.ts`, `account-catalogue.public.ts` |
| **settlement** | Statements, payouts, destinations, collections | `settlement_runs`, `settlement_statements`, `settlement_statement_lines`, `settlement_entry_claims`, `settlement_carries`, `payout_destinations`, `settlement_payouts`, `settlement_payout_allocations`, `settlement_payout_cases`, `settlement_payout_case_checks`, `settlement_collections`, `payout_webhook_events`, `payout_provider_accounts` | – |
| **configuration** | Business policies | `policy_revisions` | `configuration.public.ts` |
| **communications** | Provider routing for codes and messages (ADR-0026) | `message_providers`, `message_operators`, `message_routes`, `message_delivery_attempts` | `communications.public.ts` |
| **notifications** | In-app records, templates, push devices | `notifications`, `notification_templates`, `notification_template_versions`, `device_tokens`, `push_deliveries` | `notifications.public.ts` |
| **files** | Uploads and object metadata | `stored_files` | `files.public.ts` |
| **support** | Support tickets | `support_tickets`, `support_ticket_messages`, `support_ticket_events` | `support.public.ts` |
| **retention** | Legal holds, purge runs | `retention_holds`, `retention_runs` | – |
| **audit-log** | Read-only audit log search | – | – |
| **realtime** | Socket.IO gateway and fan-out | – | – |
| **staff-overview** | The staff home page: waiting work and the week's orders, `GET /admin/overview` (T-WEB-018). Asks the other modules' public ports; owns nothing | – | `staff-overview` |
| **staff-choices** | The lists staff choose from instead of typing ids, `GET /admin/choices/*` (T-WEB-019). Asks the other modules' public ports; owns nothing | – | `staff-choices` |
| **reporting** | Puts the report design on a report and gives it as a preview or a file (T-SETTLEMENT-010). The module that owns a report builds its content | – | `reporting.public.ts` |
| *platform/documents* | Writes a report as Excel, Word and PDF, Arabic included, without a library (session 68) | – | `platform/documents` |
| *platform/staff-work* | Registry where each module registers its counts of waiting work and the permission to do it, so no module reads another's tables | – | `platform/staff-work` |
| *platform/audit* | Append-only audit trail | `audit_logs` | `platform/audit` |
| *platform/messaging* | Outbox, relay, consumer de-duplication | `outbox_messages`, `processed_messages` | `platform/messaging` |
| *platform/idempotency* | Idempotency keys | `idempotency_records` | `platform/idempotency` |

**Dependency rule.** There are no cycles between the Nest modules (several split a `-core` module for this), but at directory level some modules import each other through public contracts (for example configuration and delivery). Where two modules must change state atomically, one calls the other's command service with the same transaction client; otherwise they communicate through outbox events. No lint rule enforces these boundaries yet.

**Known exceptions** (direct reads of another module's table): delivery reads `courier_cash_reconciliations` (payments) and `ledger_transactions` (ledger); ledger reads `settlement_entry_claims` (settlement); several modules read `markets` and `currencies` (geo); communications and payments read `audit_logs`.

## 5. Key runtime flows

- **Request:** request-id middleware → helmet / CORS / body limit → guards (Phase 2) → validation pipe → controller → use case → transaction (business change + outbox row) → envelope interceptor → response.
- **Event:** outbox relay → BullMQ `integration-events` → consumer → handlers (notifications, realtime fan-out, ledger posting). See [ADR-0005](adr/0005-outbox-and-jobs.md).
- **Order to delivery:** see [`order-lifecycle.md`](order-lifecycle.md) and [`delivery-lifecycle.md`](delivery-lifecycle.md).

## 6. Deployment topology

The deployment topology is documented in [`deployment.md`](deployment.md): a reverse proxy with TLS, API instances, worker instances, and private PostgreSQL and Redis. A single API instance does not need the Socket.IO Redis adapter. Add the adapter before scaling to two instances (plan §12.5).

## 7. Architecture decisions

[ADR-0001](adr/0001-record-architecture-decisions.md) · [ADR-0002 versions](adr/0002-toolchain-versions.md) · [ADR-0003 monorepo](adr/0003-monorepo-tooling.md) · [ADR-0004 API conventions](adr/0004-api-conventions.md) · [ADR-0005 outbox](adr/0005-outbox-and-jobs.md)
