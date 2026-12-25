# Logging: inventory and security events

What is logged, where it goes, who can read it and for how long (ASVS 16.1.1, 16.2.3). Traces and metrics are described in [`observability.md`](observability.md). Nothing here has been checked on a production server: there is none yet.

## Rules

- No tokens, passwords, one-time codes, delivery PINs, card data, bank details or full addresses (AGENTS.md §6). The redaction list is `apps/api/src/platform/logging/redact-paths.ts`; extend it with every new sensitive field.
- Staff search terms (`?q=`) are removed from API lines (`redact-search.ts`), and the proxy keeps no query string at all.
- Times are UTC. A line written while the API serves a request carries the request ID, and the signed-in `userId` and `sessionId` once known.

## Inventory

| Source | Events | Format | Stored in | Kept | Who can read it |
|---|---|---|---|---|---|
| API (`delivery-api`) | One line per request except health checks; security events (below); errors | Pino JSON on standard output | Docker `json-file` logs on the application host | 5 files of 10 MB per container (`deploy/compose.yaml`) | Host administrators |
| Worker (`delivery-worker`) | Job, outbox and schedule events; errors | Pino JSON | Same | Same | Same |
| Admin and merchant consoles | Server start, unexpected errors of the web server | Plain text on standard output | Same | Same | Same |
| Reverse proxy (Caddy) | Access lines and errors, without query strings, credentials or cookies; no line for map tiles | JSON on standard output (`deploy/Caddyfile`) | Same | Same | Same |
| PostgreSQL, Redis, object storage | Each server's own messages | Their formats | Docker `json-file` logs of the data services (`deploy/compose.data.yaml`) | Same | Same |
| Audit trail | Who did what to which record: sign-ins, account security, administration, money | Rows in `audit_logs`, append-only | PostgreSQL | [`retention.md`](retention.md): security events and profile views 730 days, the rest indefinitely | Staff with `audit.read` (Admin → Audit), database administrators |
| Traces and metrics | [`observability.md`](observability.md) | OTLP | Off unless `OTEL_ENABLED`; no store is chosen (D-026) | — | — |
| Mobile apps | Nothing is sent to a log service | — | — | — | — |

Logs are not sent to any other system, and nothing alerts on them (ASVS 16.4.2, 16.4.3; D-061e).

## Security events

Each line has `securityEvent`, so one filter finds them all.

| `securityEvent` | When | Level | Also counted in |
|---|---|---|---|
| `authentication` | A session is refreshed (`factor: refresh_token`), or a socket is admitted (`factor: access_token` or `socket_ticket`) | info | — |
| `access_refused` | 401, 403, a failed second factor or step-up (`MFA_CODE_INVALID`, `STEP_UP_FAILED`), an ownership refusal answered 404 (merchant and branch membership, files), a refused socket | warn | `security.access_refused` |
| `resource_not_found` | A signed-in account got 404. Ownership checks written as a filter in the query cannot be told from a missing row, so both are here | warn | `security.request_refused` |
| `input_refused` | 400, 413 or 415 | warn | `security.request_refused` |
| `rule_refused` | 409 or 422: a business rule or the record's state refused it | warn | `security.request_refused` |
| `limit_reached` | 429, over HTTP or on a socket | warn | `security.request_refused` |

Refusal lines carry `status`, `code`, `method`, `route` (the template, not the path), `userId` and `sessionId` when signed in, `requestId` and `suppressed`. They carry no message or field detail.

**Audit rows** record the sign-ins themselves and their failures (`auth.login_succeeded` with `factor`, `auth.login_failed`, `auth.account_locked`, `auth.mfa_*`, `auth.step_up`, password changes and session endings).

**Budget.** Per process and minute, separately for `access_refused` and for the other refusals: at most 60 lines for anonymous requests, 10 per signed-in account and 600 for all signed-in accounts. `suppressed` says how many were counted but not written since the line before. The counters are never sampled, and the ordinary request line is written for every request.

Code: `apps/api/src/platform/observability/security-events.ts`. Tests: `security-events.spec.ts`, `test/integration/security-logging.int-spec.ts`.
