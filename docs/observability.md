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
| `retention.runs`, `retention.rows_purged` | category, mode, status | Retention runs and the rows they removed or erased ([retention](retention.md)) |
| `outbox.messages`, `outbox.oldest_age` (s) | state: pending, unconfirmed, parked | Stuck or parked events (worker) |
| `payments.reconciliation.checks` | kind, result | Provider checks of unconfirmed payments and refunds (worker and admin) |
| `payments.reconciliation.escalated` | kind, status | Cases waiting for a person (worker); alert rule in the [runbook](runbooks/payment-reconciliation.md) |
| `payments.outgoing.held` | cause | 1 while outgoing money is held for that cause (worker); alert on any 1 you did not cause ([ADR-0043](adr/0043-outgoing-money-hold.md)). The worker also logs once per change of state |
| `payments.reconciliation.open`, `.open_oldest_age` (s) | kind | Unresolved cases, such as unknown outcomes (worker) |
| `payments.reconciliation.fee_not_reported` | none | Captures without a reported fee (worker) |
| `payments.lookup.inconclusive` | kind: refund, payout | Held because the provider could not say |
| `settlement.payout_cases.open`, `.oldest_age` (s) | kind | Unresolved payout cases (worker) |
| `communications.receipts`, `communications.receipts.refused` | provider, state, result (applied, unchanged); reason (account, signature) | Delivery receipts from SMS and WhatsApp providers; no alert |
| `payments.webhook.refused`, `settlement.payout_webhook.refused` | reason (and provider) | Webhooks refused before storage |
| `delivery.unassigned`, `.oldest_age` (s) | state: searching, escalated | Deliveries without a courier (worker) |
| `app.errors` | source: http, job, worker-loop, process | Unexpected errors |
| `security.access_refused` | status, code, actor: user or anonymous | Refused access (below); a rise suggests probing or a broken client |

Several worker instances report the same queue and outbox gauges: take the maximum, not the sum.

## Logs

Pino lines inside a traced operation carry `trace_id` and `span_id`. Request lines already carry the request ID (`req.id`), and the "Unhandled error" line carries `requestId` too. Client responses are unchanged (`meta.requestId` only).

## Security events (refused access)

The HTTP exception filter records every 401 and 403, a failed second factor or step-up (`MFA_CODE_INVALID`, `STEP_UP_FAILED`), and the ownership refusals that answer 404 so as not to reveal that the resource exists (merchant and branch membership, and files). Each is counted in `security.access_refused` and logged at `warn` as `Access refused` with `securityEvent: "access_refused"`:

`status`, `code`, `method`, `route` (the route template, not the path), `userId` and `sessionId` when signed in, `requestId`, `suppressed`. No token, phone, email, address or request content. Like every line written during a request it also carries the request object, with credentials redacted and the query string removed.

Per process and minute at most 60 lines for anonymous requests, 10 per signed-in user and 600 for all signed-in users are written; `suppressed` says how many were counted but not written since the line before. The counter is never sampled. The ordinary request line is separate and unsampled; in the Compose deployment Docker's log rotation bounds the disk (`deploy/compose.yaml`).

Not covered: ownership checks that are a filter in the query itself (for example a customer asking for another customer's order) cannot be told apart from a missing resource; refused Socket.IO handshakes; 429 rate limiting. Alert rules exist as files ([deploy/monitoring](../deploy/monitoring/README.md)); nothing delivers them yet (D-061e).

## Error tracking

`captureError` (`platform/observability/error-reporting.ts`) receives unexpected HTTP errors, failed jobs, relay and sweeper failures and, when telemetry is on, uncaught exceptions. It redacts, marks the active span and counts `app.errors`. A tracker is added later by implementing `ErrorReporter` and calling `setErrorReporter`; none is registered today. A crash can end the process before its last telemetry is sent; the log is the record.

## Redaction

Every span passes `SanitizingSpanExporter` before export: keys from the Pino redaction list (plus phone, email, token and similar names) and client addresses are censored, query strings dropped, SQL string literals replaced, and phone numbers, emails, tokens and connection-string credentials removed from text. It is a safety net: never add personal data to span attributes or metric attributes. Free-text names and street addresses cannot be recognised by pattern.

## Not done

Choice of backend and export in production (D-026), running the alert rules and dashboard of [deploy/monitoring](../deploy/monitoring/README.md) and delivering alerts (D-061e), an error tracker, browser and mobile telemetry. Telemetry has not been run against a real collector or under load.

A refund or payout held because the provider could not say whether it already holds it logs a warning once per worker process, code `REFUND_LOOKUP_INCONCLUSIVE` or `PAYOUT_LOOKUP_INCONCLUSIVE` ([ADR-0043](adr/0043-outgoing-money-hold.md)).
