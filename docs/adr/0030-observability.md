# ADR-0030: Observability with OpenTelemetry

- Status: accepted (engineering choice; the exporter backend stays open, D-026)
- Date: 2026-12-08 (session 46a, T-OPS-001)

## Context

Plan §23.1 needs traces, metrics and error tracking for the API and worker. Hosting is undecided, so no vendor may be assumed. The backend is ESM, where instrumentation must be in place before a library is imported.

## Decision

1. **OpenTelemetry with OTLP over HTTP**, off by default.
2. **Thin entrypoints.** `main.ts` and `worker.main.ts` validate the environment, start telemetry when enabled (registering `@opentelemetry/instrumentation/hook.mjs` with `module.register`), then import the application dynamically. Chosen over `node --import` so Docker, Compose, `nest start` and package scripts need no change. The hook is limited to http, https, express, pg and ioredis.
3. **Only the instrumentations used** (http, express, pg, ioredis); not the auto-instrumentation bundle. Prisma runs on node-postgres, so pg covers it.
4. **Manual spans over `@opentelemetry/api`** for the outbox, BullMQ and Socket.IO admission; they are no-ops without the SDK. Trace context travels in the existing outbox `headers` column.
5. **Redaction at the exporter**, so it applies whatever created the span.
6. **Push metrics only**: no `/metrics` route, so the public surface is unchanged. Queue and outbox gauges are read by the worker.
7. **Error tracking is a port** (`ErrorReporter`), with no SaaS SDK.
8. **Inbound trace headers** may set the trace id but not the sampling decision.

## Consequences

- Application code imported statically by an entrypoint would not be instrumented; keep the entrypoints thin.
- Jest's module registry bypasses the loader hooks, so the integration test compiles the app and runs it in a child process (`test/fixtures/otel-probe.mjs`).
- `module.register` is deprecated in Node releases after the pinned 24 line; revisit when upgrading Node.
