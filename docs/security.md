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

## Session 15 controls

- **Application-scoped sessions (DC-002):** a session's permissions are the account's role permissions limited to its application (customer app, courier app, merchant web, admin web). The application is bound at sign-in after the server checks eligibility, and refresh keeps it, so a session never widens. Tested: a courier's customer-app session gets 403 on courier routes.
- **Business policies (DC-001, ADR-0012):**
  - every change needs the policy's permission (operations or finance) and a reason, carries the expected revision, and is audited with the previous and new value;
  - revisions are append-only (REVOKE + trigger);
  - values are validated against typed schemas with ranges;
  - invariants (authorization, database guards, ledger balance, OTP security) are not policies and cannot be switched off.
- **Gap:** step-up (recent) authentication for sensitive changes is not implemented (T-AUTH-020).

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

## Second factor and sign-in settings (T-AUTH-022, ADR-0047)

- Platform staff (`ADMIN_MFA_REQUIRED`) and merchant owners (`MERCHANT_OWNER_MFA_REQUIRED`) must have a TOTP factor. Neither setting can be off in a deployed environment. Couriers and customers have none yet.
- Owner rights are refused by the single membership authority (`MembershipAccess`) unless the account has a factor and the session verified it, whichever application the session belongs to. Nothing is cached.
- Enrolment, new recovery codes, turning the factor off and phone or email changes need a recent proof. The former contact is told, without any code or new contact; where no provider can send, the change still happens and the in-app notification remains.
- A first enrolment rests on the password alone. The holder is therefore told (in-app, and email or SMS) when a factor is added or turned off; replaced recovery codes are told in the app.
- A lost factor is reset by a super administrator ([procedure](runbooks/support-procedures.md)).

## Catalogue import (T-CATALOG-007)

- The uploaded file is read as text by the API's own CSV reader; it is never stored. 512 KB and 2,000 rows at most; the 1 MB body limit applies to the two import routes only.
- A preview is never trusted: confirming re-reads the file and re-plans it under locks ([`api-contracts.md`](api-contracts.md)).
- Files the system produces put `'` before a cell a spreadsheet would run as a formula.
- Ids in a file are looked up in the caller's branch only; another store's id reads as unknown.

## Planned controls

- **Rate limiting.** `@nestjs/throttler` with Redis storage: a global default plus strict limits on auth, OTP, payment and location (T-FOUND-019).
- **CSRF** protection for cookie-based BFF sessions (T-AUTH-010).
- **Uploads.** MIME type is sniffed from content, size limits apply, buckets are private, presigned URLs are short-lived, and images are re-encoded (T-CATALOG-003).
- **SSRF.** The server never fetches URLs supplied by users. If that is ever needed, it uses an allow-list (plan §20.3).
- **Dependencies.** `pnpm audit` runs in CI (report-only for now). Image scanning is planned in T-SEC-004.
- **Secrets in production.** A secret manager, or the deploy platform's secret store (D-026). Signing keys use key IDs for rotation. Every secret has a documented rotation procedure.
- **TLS** everywhere in production, terminated at the reverse proxy. Database TLS is used if the database is not on a private host network.
- **Admin hardening.** MFA (D-002d), a separate admin origin, and an optional IP allow-list.

## Privacy and retention (D-023, approved as initial technical policy)

Approved in session 10 as the initial **technical** policy, subject to legal confirmation. All periods are configuration. **No Yemeni statutory period is invented**, and irreversible purges stay disabled in production until the policy is reviewed (legal holds and exceptions always win over a purge).

| Data | Retention | Notes |
|---|---|---|
| Raw courier GPS pings | 30 days | **[Implemented]** ([retention](retention.md); off in production until legal review). A per-delivery summary (distance, timestamps) stays with the delivery |
| Courier's latest location | Overwritten; removed when no longer needed | Visible to the customer only during an active authorised delivery, after pickup, rounded (policy `delivery.tracking`, T-MOBILE-004; [rules](delivery-lifecycle.md#access-to-customer-data-d-023)) |
| Idempotency response records | 72 h (unless a longer workflow needs them) | Implemented as `expires_at` (session 10: 48 h → 72 h). Duplicate **financial** posting is prevented permanently by the ledger's unique source key, not by these records. |
| Financial source references and posting de-duplication | With the financial records | |
| Processed-event markers | At least the maximum retry and replay window | Never deleted while an event can still be replayed |
| Notification payloads | 90 days | |
| Audit logs | 2 years (initial) | Purged only through the retention job flag **[Implemented]** (365-day floor in the database) |
| Merchant verification documents | Kept, including replaced ones | No purge until the legal review (D-022, session 33) |
| Orders and financial records | Statutory and contractual periods (to be confirmed) | Never soft-deleted |
| Deleted customer accounts | Personal data anonymised when legal and operational retention allows; order financials kept | |

Access rules: live courier tracking only during an active authorised delivery; courier access to customer phone, address and instructions ends when the assignment ends or is transferred; exceptional later access is permission-gated and audited.
