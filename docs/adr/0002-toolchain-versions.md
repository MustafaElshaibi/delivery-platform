# ADR-0002: Toolchain and dependency versions

- **Status:** Accepted (reversible; stays within the approved stack)
- **Date:** 2026-11-24
- **Related:** plan §3, §3.1; TR-B12

## Context

Plan §3.1 asks for pinned, stable and mutually compatible versions. The versions available on npm on 2026-11-24 contained several traps.

## Decision

| Component | Pinned version | Reason |
|---|---|---|
| Node.js | 24 LTS, 24.22.3 in CI/Docker (`.node-version`), engines `>=24.13 <25` | Current LTS line |
| pnpm | 12.30.1 (`packageManager`; 12.4.2 until 2026-12-26) | Dependency build scripts must be allow-listed in `pnpm-workspace.yaml` (`allowBuilds`). |
| TypeScript | **6.0.3** | TS 7.0 (the native compiler) is outside the supported range of `ts-jest` (`<7`) and `typescript-eslint` (`<6.1`). |
| NestJS | **12.6.0**, ESM-only | Current major. A spike (Nest 12, Jest 30, ts-jest ESM, Supertest) passed. |
| Jest / ts-jest | 30.5.2 / 29.4.15, run with `node --experimental-vm-modules` | Required for ESM. The plan mandates Jest. |
| Prisma | **7.10.1** (`prisma`, `@prisma/client`, `@prisma/adapter-pg`) | npm's `latest` tag points to `8.0.0-rc.35`, a release candidate. 7.10.1 is the newest stable release. Prisma 7 uses driver adapters and `prisma.config.ts`, and does not load `.env` automatically. |
| firebase-admin | **14.6.0** (T-NOTIFY-003, ADR-0039) | Official FCM SDK for the push adapter. Installed at the version that passes the minimum release age. Its install scripts (`@firebase/util`, `protobufjs`) are not allow-listed (`allowBuilds: false`); neither is needed. `pnpm peers check` reports only the existing `openapi-typescript` / TypeScript 6 peer, nothing from firebase-admin. |
| BullMQ | **5.81.6** (with ioredis 5.11.1) | BullMQ 6, released 2026-07, made the Redis client pluggable and changed its connection API. 5.x is the mature, well-documented line. Upgrading to 6 is a separate task once its migration guide has been reviewed. |
| Validation | `class-validator` 0.15 + `class-transformer` 0.5 | `nestjs-zod` 5.6 does not support Nest 12. `@nestjs/swagger` 12 natively reads class-validator DTOs. Zod remains in use for environment validation and in the web apps. |
| Logging | `nestjs-pino` 5.3.2 / `pino` 10 | Supports Nest 12 |
| PostgreSQL | `postgis/postgis:18-3.6` | Current PostgreSQL with PostGIS available for Phase 3 |
| Redis | `redis:8.10.3-trixie` | Pinned patch tag. AOF persistence and `noeviction` are required by BullMQ. |

## Consequences

- **ESM test caveat.** `jest.mock()` does not work for ES modules. Tests substitute dependencies through Nest DI, which the architecture favours anyway. Node prints an `ExperimentalWarning` for VM modules. If this path becomes unstable, the fallback is NestJS 11.2.x (CommonJS), which still receives patches. Switching the test runner to Vitest would change the approved stack and needs approval.
- **Jest environments.** Each Jest environment gets its own copy of `process.env`, so `test/setup-env.ts` parses `.env.test` with `util.parseEnv` instead of `process.loadEnvFile`.
- **Upgrades** happen one at a time, with the full test suite run after each (plan §3.1).

## Addendum: session 3 (2026-11-24)

| Package | Version | Finding |
|---|---|---|
| `@nestjs/throttler` | **removed** | 6.8.0 is CommonJS and `require()`s the ESM-only `@nestjs/common` 12. Jest's ESM runtime rejects this as a require cycle. Rate limiting is an in-house Redis guard (`platform/rate-limit/rate-limit.ts`). |
| `argon2` | 0.45.2 | Native build; allowed in `allowBuilds` |
| `jose` | 6.2.18 | ESM; EdDSA (Ed25519) JWTs |
| `libphonenumber-js` | 1.13.17 (`/max` metadata) | Jest warns about JSON imports without import attributes. The warning is harmless and comes from the library. |
| `otpauth` | 9.6.0 | TOTP |
| `openapi-typescript` | 7.13.0 | Declares a peer of `typescript ^5`. Generation verified on TS 6.0.3; `pnpm peers check` reports this one known mismatch. |
| `openapi-fetch` | 0.17.0 | Runtime client for `@dp/api-client` |
| `@redocly/cli` | 2.83.0 | OpenAPI lint (dev only) |

## Addendum: session 9 (2026-11-25), security override

| Package | Version | Finding |
|---|---|---|
| `effect` (via `@prisma/config`) | **3.22.5** (override; Prisma 7.10.1 pins 3.20.0) | The first CI audit flagged GHSA-7589-6fvf-x4pw (ReDoS in `Schema.TemplateLiteral`, fixed in 3.22.1). Low exposure: only Prisma's config loader uses it, on our own `prisma.config.ts`. The override is scoped (`'@prisma/config>effect'` in `pnpm-workspace.yaml`) and stays within major version 3. 3.22.5 is older than the release-age minimum, so no policy exception was needed. Verified: `prisma validate`, `migrate status`, `migrate deploy`, `migrate diff` (empty), and every test suite. `pnpm audit --prod`: no known vulnerabilities. **Remove the override** when a Prisma release depends on effect ≥3.22.1. |

Testing note: Prisma 7 loads its WASM query compiler with a dynamic `import()` on the first query. Jest forbids dynamic imports *between* tests, so suites that start background loops (relay, consumers) must issue one query in `beforeAll` first.

## Addendum: session 18 (2026-11-26), Flutter

| Package | Version | Finding |
|---|---|---|
| Flutter / Dart | 3.50.1 / 3.14.0 (stable) | `flutter doctor`: Flutter and Chrome OK; no Android SDK; Visual Studio incomplete (Windows desktop builds are not needed). Material is the separate `material_ui` package (1.11.1). |
| `swagger_parser` | 2.3.0 | Dart client generator (ADR-0013). 2.4.0 was two days old and skipped. |
| `dio` | 5.11.1 | HTTP for the generated client and mobile-core |
| `flutter_secure_storage` | 11.2.0 | Token storage |
| `flutter_riverpod` | 3.5.0 | App dependency injection |
| `flutter_lints` | 6.0.0 | Lints, plus strict casts and raw types |

`flutter pub get` reports four transitive packages with newer versions that the constraints exclude; none is a direct dependency.

## Addendum: sessions 22–23 (2026-11-27), courier app

| Package | Version | Finding |
|---|---|---|
| `url_launcher` | 6.3.3 | Dialler and maps from the courier app. Its Android implementation 6.3.35 was 10 days old. |
| `flutter_local_notifications` | 23.0.3 | Offer alerts. Needs core library desugaring (`desugar_jdk_libs` 2.1.4) and `compileSdk` 37; together with `androidx.core` 1.19 it fails the AAR metadata check on 36. 23.0.4 was 4 days old and skipped. |

## Addendum: session 24 (2026-11-27), realtime

| Package | Version | Finding |
|---|---|---|
| `@nestjs/websockets`, `@nestjs/platform-socket.io` | 12.6.0 | Same release line as the other Nest packages. |
| `socket.io` / `socket.io-client` | 4.8.4 | Server in the API; client in merchant-web and in the API's integration tests. |
| `@socket.io/redis-adapter` | 8.3.0 | Lets the worker reach sockets in the API and spreads events across API instances. Uses the existing ioredis client. |
| `@socket.io/redis-emitter` | 5.1.0 | Used by the worker to publish without running a Socket.IO server. |
| `socket_io_client` (Dart) | 3.1.6 | Compatible with Socket.IO 4 servers. Used by mobile-core's `LiveConnection`. |

## Addendum: session 28 (2026-11-29), deployment

| Package or image | Version | Finding |
|---|---|---|
| `srvx` | 1.0.8 | Production server for both consoles ([ADR-0021](0021-vps-deployment.md)). Already in the lockfile through TanStack Start's plugin core; now a direct dependency of `@dp/admin-web` and `@dp/merchant-web`. No release-age exception was added. |
| `nitro` | 3.0.261103-rc (not used) | TanStack Start's documented adapter; still a release candidate. |
| `caddy` image | 2.11.9-alpine | Reverse proxy with automatic HTTPS. |
| `chrislusf/seaweedfs` image | 4.55 | The owner's object storage choice; the open-source MinIO server is archived ([ADR-0022](0022-object-storage.md)). |
| `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` | 3.1178.0 | S3 client for the storage adapter; one release behind the newest (release-age rule), no exception added; `pnpm peers check` shows only the known `openapi-typescript` note. |

## Addendum: session 44 (2026-12-06), transactional email

| Package or image | Version | Finding |
|---|---|---|
| `nodemailer` | 10.6.3 | SMTP adapter (T-NOTIFY-004). 10.6.4 was released the same day and skipped (release-age rule); no exception added. Ships its own types. |
| `axllent/mailpit` image | v1.34.1 | Development mail catcher, bound to 127.0.0.1. |

## Addendum: session 46a (2026-12-08), observability

| Package or image | Version | Finding |
|---|---|---|
| `@opentelemetry/api` | 1.10.0 | Peer of everything below. |
| `@opentelemetry/core`, `context-async-hooks`, `resources`, `sdk-metrics`, `sdk-trace` | 3.1.2 | The 3.x line. `sdk-trace` replaces `sdk-trace-node`/`-base` 2.x, which refuse API 1.10. |
| `@opentelemetry/instrumentation`, `instrumentation-http`, `exporter-trace-otlp-http`, `exporter-metrics-otlp-http` | 0.302.0 | Experimental line matching core 3.x. |
| `@opentelemetry/instrumentation-express` / `-ioredis` / `-pg` | 0.74.1 / 0.74.1 / 0.79.1 | Contrib releases for instrumentation 0.302. |
| `@opentelemetry/semantic-conventions` | 1.45.0 | |
| `otel/opentelemetry-collector` image | 0.140.0 | Development only (compose profile `observability`). Tag confirmed to exist; the container has not been run. |

All pinned exactly. No release-age exception was added; `pnpm peers check` shows no OpenTelemetry issue.

## Addendum: T-SETTLEMENT-002 R1 (2026-12-11), property tests

| Package | Version | Finding |
|---|---|---|
| `fast-check` (devDependency of `@dp/api`) | 4.2.0 | Property tests for posting rules (ADR-0038). Newer 4.x releases exist; 4.2.0 is well past the release-age rule, so no exclusion was added. Test-only; not bundled. |

## Addendum: T-PAYMENT-007 (2026-12-11), Stripe SDK

| Package | Version | Reason |
|---|---|---|
| `stripe` | **23.2.0** (exact pin, `apps/api`) | Official SDK for the test-mode Checkout adapter. Published 2026-11-19, so it is older than the release-age minimum without any exclusion. npm `latest` was 23.3.0 (2026-12-08), too new. Default API version of this SDK: `2026-11-18.endive`. `pnpm peers check`: no stripe findings; the only open item is the existing `openapi-typescript` wanting TypeScript 5.x. |

The SDK is used only inside `payments/infrastructure/stripe/stripe-gateway.ts`, with `maxNetworkRetries: 0` (the payment service owns retry policy) and telemetry off.

## Addendum: T-SEC-004 (2026-12-22), production dependency advisories

| Package | From → to | How | Finding |
|---|---|---|---|
| `cross-spawn` | 7.0.6 → 7.1.2 | Lockfile (`pnpm -r update`); `foreground-child` and `cross-env` already allow it | Windows command and argument injection (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f). 7.1.x now escapes batch-file arguments differently and refuses line breaks; the source diff was read. Not yet exercised on the Windows dev machine (`argon2`'s install script runs it). |
| `ws` | 8.21.3 → 8.23.0 (merchant web) | `engine.io-client` 6.6.8 → 6.6.9, inside `socket.io-client`'s range; 6.6.9 itself requires `ws ^8.23.0` | GHSA-37g9-w4hg-h9qr. No override needed. |
| `semver` | 7.8.5 → 7.8.6 | Override `bullmq>semver` (exact pin) | GHSA-rfgr-cjwv-66j6. |
| `mysql2` | 3.24.4 → 3.26.1 | Override `prisma>mysql2` (exact pin) | GHSA-f763-mv98-7rv9. Never loaded: PostgreSQL only. |
| `cron-parser` | 4.9.0, **unchanged** | Accepted | GHSA-r9w7-75q6-r884 (heap exhaustion from a crafted cron expression). Not reachable by users: the only expression parsed is `RETENTION_SCHEDULE_CRON`, a code default that the operator may override; no request or stored data reaches it. No BullMQ 5.x declares a fixed version; BullMQ 6.4.0 is the first that does (`cron-parser` 5.10.2). Forcing 5.x under BullMQ 5.81 is not done. Revisit with the BullMQ 6 upgrade. |

No release-age exception was added. `pnpm audit --prod` reports only `cron-parser`.

## Addendum: T-SEC-004 (2026-12-26), pnpm

| Package | From → to | Finding |
|---|---|---|
| `pnpm` | 12.4.2 → 12.30.1 | GHSA-jg5c-8mvg-5wph, rated critical, fixed in 12.10.0: with the global virtual store, a crafted dependency version can write files outside the store. The project does not switch that store on, so exposure was low, but pnpm runs on every developer machine and in CI. 12.31.0 was a day old, so the release before it was taken. The lockfile changed only in pnpm's own entries. |

No release-age exception was added. `pnpm audit --prod` again reports only `cron-parser`.

## Addendum: T-MOBILE-013 (2026-12-26), push in the mobile apps

Added to `packages/mobile-core`, with Flutter 3.50.1 (Dart 3.14). `firebase_messaging` is also a direct dependency of the courier app, which registers the background handler.

| Package | Version | Why |
|---|---|---|
| `firebase_core` | 5.3.0 | Official FlutterFire; starts Firebase from build settings |
| `firebase_messaging` | 17.2.0 | Official FlutterFire; device token, messages, taps |
| `flutter_local_notifications` | 23.0.3 | Same version the courier app already used: channels, the offer's timeout, showing a message while the app is in front |

See [ADR-0051](0051-mobile-push.md). Release APKs of both apps were built with these versions on 2026-12-26.
