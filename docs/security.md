# Security, threat model, and privacy

> Sources: plan §4.4, §12.3, §15.2, §17.3, §20. Identity and authorization details are in [`identity-and-access.md`](identity-and-access.md).

## Implemented controls (Phase 1)

| Control | Where | Verified by |
|---|---|---|
| Fail-fast configuration validation. Production rejects Swagger, and deployed environments reject placeholder credentials. | `config/env.ts` | `env.spec.ts`, manual container test |
| Security headers via helmet; `x-powered-by` disabled | `configure-app.ts` | e2e "security headers" |
| CORS allow-list from configuration, with credentials enabled | `configure-app.ts` | e2e "CORS" |
| 100 kB JSON body limit | `configure-app.ts` | e2e "PAYLOAD_TOO_LARGE" |
| Strict DTO validation that rejects unknown fields | `validation.ts` | e2e "VALIDATION_FAILED" |
| Errors never leak stack traces or internal messages | `error-mapping.ts` | unit and e2e tests |
| Inbound request ID accepted only as a UUID (prevents log injection) | `request-id.ts` | e2e |
| Log redaction of authorization headers, cookies, tokens, passwords, OTP and card fields | `logging.module.ts` | Configuration (a redaction unit test is planned) |
| Append-only audit log, enforced by the database | migration trigger | integration test |
| Non-root container user | `Dockerfile` | `docker run … id` gives uid 1000 (node) |
| Database and Redis bound to 127.0.0.1 locally; Redis has a password, AOF and `noeviction` | `compose.yaml` | Manual |
| Secrets excluded from git: `.env*` ignored except the examples | `.gitignore` | Manual |

## Threat model (STRIDE summary for the MVP)

| Threat | Example | Mitigation | Phase |
|---|---|---|---|
| Spoofing | Stolen refresh token | Rotation with reuse detection, short access TTL, session revocation | P2 |
| Spoofing | Fake payment webhook | Signature verification, event de-duplication, amount and reference matching | P8 |
| Tampering | Client sends its own price, total or status | Server-side pricing; whitelist validation; state machines with conditional updates | P1 ✅ / P4 |
| Tampering | Courier fakes GPS | Plausibility checks, staleness flags, admin review | P6 |
| Repudiation | Admin denies issuing a refund | Append-only audit log with actor and request ID | P1 ✅ / P2 |
| Information disclosure | IDOR on `/orders/:id` | Ownership filter in every query; 404 for resources the caller cannot see; T-SEC-001 suite | P2–P5 |
| Information disclosure | Courier sees customer data early | Data shown only after assignment, with time-limited access | P6 |
| Information disclosure | PII in logs or push notifications | Redaction; minimal event payloads; lock-screen rules | P1 ✅ / P7 |
| Denial of service | OTP or login flooding; large bodies | Rate limits per IP and account; body limits | P1 ✅ / P2 |
| Elevation of privilege | Merchant staff edits another store; client joins the `admin:operations` room | Membership checks; server-assigned rooms | P2 / P5 |

## Planned controls

- **Rate limiting.** `@nestjs/throttler` with Redis storage: a global default plus strict limits on auth, OTP, payment and location (T-FOUND-019).
- **CSRF** protection for cookie-based BFF sessions (T-AUTH-010).
- **Uploads.** MIME type is sniffed from content, size limits apply, buckets are private, presigned URLs are short-lived, and images are re-encoded (T-CATALOG-003).
- **SSRF.** The server never fetches URLs supplied by users. If that is ever needed, it uses an allow-list (plan §20.3).
- **Dependencies.** `pnpm audit` runs in CI (report-only for now). Image scanning is planned in T-SEC-004.
- **Secrets in production.** A secret manager, or the deploy platform's secret store (D-026). Signing keys use key IDs for rotation. Every secret has a documented rotation procedure.
- **TLS** everywhere in production, terminated at the reverse proxy. Database TLS is used if the database is not on a private host network.
- **Admin hardening.** MFA (D-002d), a separate admin origin, and an optional IP allow-list.

## Privacy and retention

The following periods are proposals pending D-023 and legal confirmation for Yemen.

| Data | Proposed retention | Notes |
|---|---|---|
| Courier location pings | 30 days | A per-delivery summary (distance, timestamps) is kept with the delivery |
| Courier's latest location | Overwritten | Visible to the customer only during an active delivery |
| Idempotency records | 48 h | **[Implemented]** as `expires_at` |
| Processed-message markers | 30 days | |
| Notification payloads | 90 days | |
| Audit logs | 2 years | Purged only through the retention job flag **[Implemented]** |
| Orders and financial records | ≥ statutory period, to be confirmed | Never soft-deleted |
| Deleted customer accounts | Personal data anonymised after the retention period; order financials kept | |
