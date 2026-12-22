# Observability

OpenTelemetry traces and metrics for the API and the worker (T-OPS-001, plan §23.1, [ADR-0030](adr/0030-observability.md)). Telemetry is **off by default**. No exporter vendor or hosted service is chosen (D-026).

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `OTEL_ENABLED` | `false` | `false`: no SDK, exporter or loader hook is loaded and nothing is sent. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | none | OTLP/HTTP base URL; required when enabled. `/v1/traces` and `/v1/metrics` are appended. |
| `OTEL_EXPORTER_OTLP_HEADERS` | empty | `key=value,key2=value2`. A secret when it holds an API key. |
| `OTEL_TRACES_SAMPLE_RATIO` | `1` | Share of traces kept, decided from the trace id. A caller's sampled flag is ignored. |
| `OTEL_METRIC_EXPORT_INTERVAL_MS` | `60000` | How often metrics are pushed (and queue and outbox gauges read). |

Local collector (prints what it receives):

```powershell
docker compose --profile observability up -d otel-collector
```

Then set `OTEL_ENABLED=true` and `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318` in `.env`.

## Traces

Services: `delivery-api` and `delivery-worker`.

| Source | Spans |
|---|---|
| HTTP (http, Express) | `GET /api/v1/...:param` with `http.route`, status and `app.request_id`. Health checks and Socket.IO transport requests are not traced. |
| PostgreSQL (pg, under Prisma) | One span per statement inside a traced operation; parameter values are never recorded. |
| Redis (ioredis) | Command name only, inside a traced operation. |
| Outbox | `outbox publish`; the trace context is stored in `outbox_messages.headers`, so request → event → job is one trace. |
| BullMQ | `<queue> process` per attempt, for the four queues. |
| Socket.IO | `socket.io admit` (connection authentication). |

Polling (relay, sweepers, BullMQ) creates no traces. Outgoing `fetch` calls (SMS providers) are not instrumented.

## Metrics

| Metric | Attributes | Use |
|---|---|---|
| `http.server.request.duration` | route, method, status | Request rate, latency, 5xx ratio |
| `db.client.connection.count`, `.pending_requests`, `.max` | pool, state | Database pool |
| `db.client.operation.duration` | operation | Query latency |
| `messaging.queue.depth` | queue, state | Queue depth (worker) |
| `messaging.queue.oldest_waiting_age` (s) | queue | Job age (worker) |
| `messaging.job.wait`, `messaging.job.duration` (s) | queue, outcome | Job delay and run time |
| `outbox.messages`, `outbox.oldest_age` (s) | state: pending, unconfirmed, parked | Stuck or parked events (worker) |
| `payments.reconciliation.checks` | kind, result | Provider checks of unconfirmed payments and refunds (worker and admin) |
| `payments.reconciliation.escalated` | kind, status | Cases waiting for a person (worker); alert rule in the [runbook](runbooks/payment-reconciliation.md) |
| `payments.outgoing.held` | cause | 1 while outgoing money is held for that cause (worker); alert on any 1 you did not cause ([ADR-0043](adr/0043-outgoing-money-hold.md)). The worker also logs once per change of state |
| `app.errors` | source: http, job, worker-loop, process | Unexpected errors |

Several worker instances report the same queue and outbox gauges: take the maximum, not the sum.

## Logs

Pino lines inside a traced operation carry `trace_id` and `span_id`. Request lines already carry the request ID (`req.id`), and the "Unhandled error" line carries `requestId` too. Client responses are unchanged (`meta.requestId` only).

## Error tracking

`captureError` (`platform/observability/error-reporting.ts`) receives unexpected HTTP errors, failed jobs, relay and sweeper failures and, when telemetry is on, uncaught exceptions. It redacts, marks the active span and counts `app.errors`. A tracker is added later by implementing `ErrorReporter` and calling `setErrorReporter`; none is registered today. A crash can end the process before its last telemetry is sent; the log is the record.

## Redaction

Every span passes `SanitizingSpanExporter` before export: keys from the Pino redaction list (plus phone, email, token and similar names) and client addresses are censored, query strings dropped, SQL string literals replaced, and phone numbers, emails, tokens and connection-string credentials removed from text. It is a safety net: never add personal data to span attributes or metric attributes. Free-text names and street addresses cannot be recognised by pattern.

## Not done

Choice of backend and export in production (D-026), dashboards and alerts (T-OPS-002), an error tracker, browser and mobile telemetry. Telemetry has not been run against a real collector or under load.

A refund or payout held because the provider could not say whether it already holds it logs a warning once per worker process, code `REFUND_LOOKUP_INCONCLUSIVE` or `PAYOUT_LOOKUP_INCONCLUSIVE` ([ADR-0043](adr/0043-outgoing-money-hold.md)).
