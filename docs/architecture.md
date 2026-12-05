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

This section answers the prompt's §9 requirement. Each module owns its tables, and no other module reads or writes them directly. Some capabilities from the request are folded into a host module where a separate module would add no value.

| Module | Responsibilities | Owns tables | Public contract (to other modules) | Emits events | Depends on |
|---|---|---|---|---|---|
| **identity** | Users, credentials, sessions, OTP, roles/permissions, suspension | `users`, `user_sessions`, `otp_challenges`, `roles`, `user_roles` | `IdentityQueries.getPrincipal(id)`, guards and decorators | `user.suspended`, `session.revoked` | platform, communications |
| **customers** (Users & Addresses) | Customer profile, addresses | `customer_profiles`, `addresses` | `AddressQueries.snapshotFor(addressId, userId)` | – | identity |
| **geo** (Cities & Service Areas) | Cities, service-area polygons, point-in-area checks | `cities`, `service_areas` | `ServiceAreaQueries.findAreaFor(point)` | – | platform |
| **merchants** (Merchants & Stores) | Merchants, stores, hours, closures, delivery settings, merchant membership | `merchants`, `stores`, `store_hours`, `store_closures`, `merchant_members` | `StoreQueries.isOpenAt()`, `MembershipQueries.assertMember()` | `store.status_changed` | identity, geo |
| **catalog** | Categories, products, variants, option groups, images | `categories`, `products`, `product_variants`, `product_option_groups`, `product_options`, `product_images` | `CatalogQueries.priceableItems(storeId, ids)` | `product.changed` | merchants, files |
| **inventory** | Stock levels, movements, reservations | `inventory_items`, `inventory_movements`, `inventory_reservations` | `InventoryCommands.reserve/release/commit(tx, …)` | `inventory.low` (later) | catalog |
| **ordering** (Cart & Pricing + Orders) | Carts, quotes, pricing rules, orders, items snapshot, status history, cancellation | `carts`, `cart_items`, `price_quotes`, `pricing_rules`, `orders`, `order_items`, `order_item_options`, `order_status_history` | `OrderQueries`, `OrderCommands.applyDeliveryEvent(tx, …)` | `order.created`, `order.status_changed`, `order.cancelled` | catalog, inventory, customers, merchants, geo |
| **delivery** (Dispatch & Delivery + Courier Management) | Courier profiles, availability, location, offers, assignment, delivery states, proof of delivery | `courier_profiles`, `courier_store_memberships`, `deliveries`, `delivery_offers`, `delivery_status_history`, `courier_locations`, `location_pings`, `proof_of_delivery` | `DeliveryQueries` | `delivery.offer_created`, `delivery.assigned`, `delivery.status_changed`, `delivery.location_updated` | ordering (via commands in the same transaction), geo, merchants |
| **payments** | Payment attempts, provider adapters, webhooks, refunds, reconciliation | `payments`, `payment_events`, `refunds` | `PaymentCommands`, `PaymentQueries` | `payment.succeeded`, `payment.failed`, `refund.completed` | ordering |
| **ledger** (Ledger & Settlements) | Double-entry ledger, cash collections, settlements | `ledger_accounts`, `ledger_transactions`, `ledger_entries`, `cash_collections`, `settlements`, `settlement_items` | `LedgerCommands.post(tx, …)` | `settlement.closed` | payments, ordering, delivery |
| **communications** | Provider routing for codes and messages, delivery attempts (ADR-0026) | `message_providers`, `message_routes`, `message_delivery_attempts` | `MessageRouter` | – | platform |
| **notifications** | In-app records, templates, channel adapters, device tokens | `notifications`, `notification_deliveries`, `notification_templates`, `device_tokens` | Consumes events only | – | identity |
| **support** (Support + Reviews) | Tickets, notes, reviews | `support_tickets`, `support_notes`, `reviews` | – | – | ordering |
| **files** | Presigned upload/download, object metadata | `stored_files` | `FileService.presignUpload()` | – | platform |
| **realtime** | Socket.IO gateway, room authorization, event fan-out | – | – | – | identity, messaging |
| *platform/audit* | Append-only audit trail **[Implemented]** | `audit_logs` | `AuditLogService.record(entry, tx)` | – | – |
| *platform/messaging* | Outbox, relay, consumer de-duplication **[Implemented]** | `outbox_messages`, `processed_messages` | `OutboxWriter.append(tx, …)` | – | – |
| *platform/idempotency* | Idempotency keys **[Implemented]** | `idempotency_records` | `IdempotencyService` | – | – |

**Dependency rule.** The graph above is acyclic. Where two modules must change state atomically, the upstream module calls the downstream module's command service with the same transaction client; delivery events updating the order state is the example. Otherwise modules communicate through outbox events. Planned CI enforcement uses `eslint-plugin-boundaries` or `dependency-cruiser` once more than one module exists (task added in T-FOUND-002 follow-up).

## 5. Key runtime flows

- **Request:** request-id middleware → helmet / CORS / body limit → guards (Phase 2) → validation pipe → controller → use case → transaction (business change + outbox row) → envelope interceptor → response.
- **Event:** outbox relay → BullMQ `integration-events` → consumer → handlers (notifications, realtime fan-out, ledger posting). See [ADR-0005](adr/0005-outbox-and-jobs.md).
- **Order to delivery:** see [`order-lifecycle.md`](order-lifecycle.md) and [`delivery-lifecycle.md`](delivery-lifecycle.md).

## 6. Deployment topology

The deployment topology is documented in [`deployment.md`](deployment.md): a reverse proxy with TLS, API instances, worker instances, and private PostgreSQL and Redis. A single API instance does not need the Socket.IO Redis adapter. Add the adapter before scaling to two instances (plan §12.5).

## 7. Architecture decisions

[ADR-0001](adr/0001-record-architecture-decisions.md) · [ADR-0002 versions](adr/0002-toolchain-versions.md) · [ADR-0003 monorepo](adr/0003-monorepo-tooling.md) · [ADR-0004 API conventions](adr/0004-api-conventions.md) · [ADR-0005 outbox](adr/0005-outbox-and-jobs.md)
