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

## File uploads and downloads (ASVS 5.1.1)

Every upload except the catalogue import goes: declare purpose, type and size → short-lived presigned upload to `pending/` (10 minutes) → the API reads it, checks it and stores it under a name it generates. Rules: `apps/api/src/modules/files/domain/file-rules.ts`.

| Purpose | Types (extension) | Largest size | Read by |
|---|---|---|---|
| Platform branding | PNG (`.png`), JPEG (`.jpg`), WebP (`.webp`) | 2 MiB | Anyone |
| Product picture | PNG, JPEG, WebP | 5 MiB | Anyone |
| Store logo (side ≤ 2048 px), store cover (≤ 4096 px) | PNG, JPEG, WebP | 2 MiB, 5 MiB | Anyone |
| Courier and merchant documents | PNG, JPEG, PDF (`.pdf`) | 10 MiB | The owner and permitted staff |
| Refund, payout, ledger-adjustment and incident evidence | PNG, JPEG, PDF | 10 MiB | Through the owning module only |
| Catalogue import (read, never stored) | CSV text | 512 KiB, 2,000 rows | — |

No archive or compressed format is accepted, so there is no unpacked size. An image may be at most 8192 pixels on a side and 50 million pixels in all. SVG and HTML are never accepted.

**Keeping files safe for whoever downloads them.** The first bytes must match the declared type and the size must match the declared size. Images are rewritten without metadata. A download carries the stored type and, for private files, a cleaned file name; files are served from their own origin with a policy that runs no script (`deploy/Caddyfile`), and private links live 5 minutes.

**When a file is bad.** A file that fails a check is refused (`FILE_CONTENT_REJECTED`), its bytes are deleted at once and the record stays as `REJECTED` with the reason. Unfinished uploads are removed by the worker after an hour. **There is no malware scan** (D-061e): a PDF that passes the type check is stored as it is, so staff should open one from an unknown source only in a viewer that runs no scripts. If a stored file is found to be malicious: tell the technical contact, find the uploader in the audit trail (`file.uploaded`) and suspend the account if it was deliberate. A public picture can be removed by its owner or, for branding, by staff. **Documents and evidence are kept and no screen deletes them**: the technical contact removes the object from storage by hand and records why.

## Outbound connections: the allow-list (ASVS 13.2.4)

The API and worker connect only to these. Adding a destination means changing this table with the code. No request body, query or record supplies an address, apart from the SMTP server below.

| Destination | Address comes from |
|---|---|
| PostgreSQL, Redis, object storage | `DATABASE_URL`, `REDIS_URL`, `STORAGE_ENDPOINT` (operator) |
| Stripe | Fixed in the Stripe library |
| Firebase Cloud Messaging and Google's token service | Fixed in `firebase-admin` |
| httpSMS, Twilio, Vonage, WhatsApp | `api.httpsms.com`, `api.twilio.com`, `rest.nexmo.com`, `graph.facebook.com`, fixed in the adapters |
| Email set by the operator | `SMTP_URL` (operator) |
| Email set on the admin pages | Only a host in `SMTP_ALLOWED_HOSTS` and a port in `SMTP_ALLOWED_PORTS` (operator); checked when saved and again when sending. In a deployed environment an empty host list allows none |
| Telemetry, when enabled | `OTEL_EXPORTER_OTLP_ENDPOINT` (operator) |

The consoles' servers call only the API (`API_URL`). The proxy calls the applications, storage and Let's Encrypt. The backup jobs call the backup stores the operator configured. **No firewall enforces this list** on a server yet (ASVS 13.2.5).

## Resource-demanding functions (ASVS 15.1.3)

The consumer timeouts to stay under: the mobile apps wait 20 seconds for an answer (2 minutes to send a file).

| Function | Cost | What prevents overuse | What keeps the answer in time |
|---|---|---|---|
| Sign-in, password change, MFA recovery codes | Argon2id: CPU and 19 MiB each; up to 10 checks for a recovery code | Per-address and per-identifier limits, account lockout, 5 code attempts per session | Fixed cost |
| Verification codes (SMS, email) | Money and a provider call | Per-identifier and per-address limits, resend wait | Sent by the worker, not in the request |
| Searches | Text scans | 2 s statement timeout, paging with a maximum size | `SEARCH_TIMEOUT` instead of a slow answer |
| Ledger and settlement reports, CSV exports | Long reads | Staff permissions; range at most 366 days; page size at most 500; write limits for posts | CSV is streamed row by row; long transactions are cut off at 60 s |
| Settlement and payout runs, rating rebuild, retention, reconciliation | Many rows | Staff only or scheduled; row locks; batches | Worker jobs, or transactions cut off at 60–120 s |
| Catalogue import | Up to 2,000 rows | 512 KiB, 1 MB body, store members only | Transaction cut off at 60 s |
| File completion | Reads and rewrites up to 10 MiB | `ACCOUNT_UPLOADS_PER_HOUR`, size and pixel limits | No decoding of pixels |
| Orders, support tickets and messages | Writes, notifications, staff time | `ACCOUNT_ORDERS_PER_HOUR`, `ACCOUNT_SUPPORT_TICKETS_PER_HOUR`, `ACCOUNT_SUPPORT_MESSAGES_PER_HOUR` |
| Messages between customer and courier | Writes, one notification while unread | `ACCOUNT_DELIVERY_MESSAGES_PER_HOUR` (120), 500 characters | — | — |
| Every signed-in change | — | `ACCOUNT_WRITES_PER_MINUTE` | — |
| Live positions | High rate | Its own per-account limit | Small fixed work |

Reads have only the per-address limit (`RATE_LIMIT_PER_MINUTE`), not a per-account one, and the database pool (10 connections per process) is shared by all of them. No load test has been run on a server ([`load-testing.md`](load-testing.md)).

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

- **Rate limiting.** Built without `@nestjs/throttler`: limits per address on sign-in and codes, per account on changes, orders, tickets, uploads and positions (`apps/api/src/platform/rate-limit/`). Reads have none.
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
