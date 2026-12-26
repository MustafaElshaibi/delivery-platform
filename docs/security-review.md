# Security review: OWASP ASVS 5.0.0, level 2 (self-review)

T-SEC-004, 2026-12-22. **This is a self-review of the code and deployment files. It is not a certification, an audit or a penetration test, and it claims no conformance.** Nothing was checked against a running production system.

Scope: the API and worker, the two web consoles, the mobile apps' session handling and the deployment files, against every level 1 and level 2 requirement. "Met" cites a file and line or a named test; line numbers are as of this review. Anything only partly met is listed as not met. Short test names such as `identity.int-spec.ts` are in `apps/api/test/integration`; "e2e" is `apps/api/test/e2e/http-pipeline.e2e-spec.ts`. ADR numbers are under `docs/adr`.

Severity is this review's own judgement of the risk for this platform, not part of ASVS.

## Summary

| Chapter | Met | High | Medium | Low | N/A |
|---|---|---|---|---|---|
| V1 Encoding and sanitization | 19 | 0 | 0 | 0 | 8 |
| V2 Validation and business logic | 11 | 0 | 0 | 0 | 0 |
| V3 Web frontend security | 18 | 0 | 0 | 0 | 1 |
| V4 API and web service | 8 | 0 | 0 | 0 | 2 |
| V5 File handling | 7 | 0 | 1 | 0 | 1 |
| V6 Authentication | 27 | 1 | 0 | 3 | 4 |
| V7 Session management | 15 | 0 | 0 | 0 | 3 |
| V8 Authorization | 7 | 0 | 0 | 0 | 0 |
| V9 Self-contained tokens | 7 | 0 | 0 | 0 | 0 |
| V10 OAuth and OIDC | 0 | 0 | 0 | 0 | 29 |
| V11 Cryptography | 13 | 0 | 0 | 0 | 1 |
| V12 Secure communication | 5 | 0 | 2 | 0 | 2 |
| V13 Configuration | 10 | 0 | 1 | 2 | 0 |
| V14 Data protection | 7 | 0 | 0 | 2 | 0 |
| V15 Secure coding and architecture | 10 | 0 | 2 | 1 | 0 |
| V16 Security logging and error handling | 13 | 0 | 1 | 2 | 0 |
| V17 WebRTC | 0 | 0 | 0 | 0 | 7 |
| **Total (253)** | 177 | 1 | 7 | 10 | 58 |

## Open findings, most severe first

| # | Severity | Finding | ASVS | What it needs |
|---|---|---|---|---|
| 1 | High | Courier and customer accounts have no second factor (merchant owners now must have one). | 6.3.3 | Couriers: a code on a new device, waiting for the SMS provider (D-061a). Customers: not for now (owner). |
| 4 | Medium | Plaintext traffic inside the deployment. | 12.3 | Owner decision (D-061f). |
| 5 | Medium | Logs stay on the host, and nothing alerts on them. | 16.4.3 | Owner: a log service (D-061e). |
| 6 | Medium | Uploaded files are not virus-scanned. | 5.4.3 | Owner: scanner and cost (D-061e). |
| 7 | Medium | Secrets are env files, not a secrets manager. | 13.3.1 | Owner: with the hosting choice (D-061e, D-026). |
| 8 | Medium | No remediation time frames for vulnerable dependencies. | 15.1.1 | Owner decision (D-061d). |

The Low findings are the remaining "Not met (Low)" rows below.

## Fixed during this review

- T-AUTH-022 (2026-12-23, former findings 2 and 3 and part of 1): a second factor for merchant owners (D-061a), a fresh proof before enrolment and phone or email changes with a notice to the old contact (D-061b), and a super-admin reset of a lost factor (D-061c). ADR-0047.
- AES-GCM decryption requires the full 16-byte tag (API secret box, both consoles' session cookies).
- API responses carry `Cache-Control: no-store`.
- The Socket.IO handshake refuses a browser `Origin` outside `CORS_ORIGINS`.
- Losing a role ends that application's sessions, and production dependency advisories are patched (earlier in T-SEC-004).
- The proxy logs no query string, credential or cookie.
- Both consoles send a nonce-based script policy and `Cache-Control: no-store`. `connect-src` and `img-src` are not set: uploads, images and signed links go to the storage origin, which the consoles are not configured with. The browser checks (`csp.spec.ts`) pass locally in both consoles.
- Refused access is counted and logged as a security event.
- 10,000 common passwords are refused.
- T-SEC-007: account screens (password, devices), lockout on current-password checks, ending sessions (MFA on, by staff, on re-sign-in), context words in passwords, the language cookie and the API and file content policies.
- T-SEC-004 follow-up (2026-12-25): 21 Low requirements. Per-account limits, an SMTP allow-list, refusal and authentication logging, recovery codes under Argon2id, no HTTP redirect on the API, ending every session, a fresh proof before ending another session, and the written log, cryptography, data, file, outbound and session documents. Each row below names its evidence.
- T-SEC-004 follow-up (2026-12-26): 3 more Low requirements (V3.4.3, V8.1.2, V13.2.2), part of V14.2.1, and a critical advisory in pnpm (ADR-0002).

## V1 Encoding and sanitization

| Requirement | Result | Evidence or gap |
|---|---|---|
| V1.1.1 | Met | JSON bodies are parsed once, then validated on the parsed object (`apps/api/src/platform/http/configure-app.ts:72`, `apps/api/src/platform/http/validation.ts:32`). |
| V1.1.2, V1.2.1, V1.2.3 | Met | React escapes console output (no `dangerouslySetInnerHTML` in `apps/*-web/src`); email HTML is escaped (`apps/api/src/modules/communications/domain/email-templates.ts:145`); API answers are serialised JSON. |
| V1.2.2 | Met | Storage URLs encode each path segment (`apps/api/src/platform/storage/s3-object-storage.ts`, `publicUrl`); download names use `encodeURIComponent` (same file, `presignGet`). |
| V1.2.4 | Met | Prisma and tagged-template raw SQL (`apps/api/src/modules/identity/application/verification.service.ts:126`). The `$queryRawUnsafe` uses take constant SQL with bound parameters (`apps/api/src/modules/delivery/application/accrual-backfill.service.ts:115`). |
| V1.2.5 | Met | No `child_process`, `exec` or `spawn` in `apps/api/src` (search, this review). |
| V1.2.6, V1.2.7, V1.2.8, V1.3.8, V1.3.9 | N/A | No LDAP, XPath, LaTeX, JNDI or memcache. |
| V1.2.9 | Met | No regular expression is built from user input (no `new RegExp` in `apps/api/src`). |
| V1.3.1, V1.3.4, V1.3.5 | Met | No HTML, Markdown or SVG input is rendered; SVG uploads are refused (`apps/api/src/modules/files/domain/file-rules.ts:31`). |
| V1.3.2 | Met | No `eval` or `Function` on data. The one Redis `EVAL` runs a constant script (`apps/api/src/platform/rate-limit/rate-limit.ts:177`). |
| V1.3.3 | Met | Bounded DTO lengths (`apps/api/src/modules/identity/presentation/identity.dto.ts:32`); file names are cleaned and truncated (`apps/api/src/modules/files/domain/file-rules.ts`, `cleanFileName`). |
| V1.3.6 | Met | **Fixed after the review:** The SMTP host and port saved on the admin pages must be listed by the operator (`SMTP_ALLOWED_HOSTS`, `SMTP_ALLOWED_PORTS`), checked when saved and again when sending; a deployed environment with no list allows none (`apps/api/src/modules/communications/domain/smtp-destination.ts`; `smtp-destination.spec.ts`; `communications-admin.int-spec.ts`, "saves SMTP settings only for a host and port the operator listed"). No other address comes from a request or record ([`security.md`](security.md#outbound-connections-the-allow-list-asvs-1324)). |
| V1.3.7 | Met | Templates allow only listed variables, substituted in one pass (`apps/api/src/modules/notifications/domain/template-renderer.ts:51`, `:116`). |
| V1.3.10 | Met | No format strings built from input. |
| V1.3.11 | Met | Nodemailer receives structured fields, with file and URL access disabled (`apps/api/src/modules/communications/infrastructure/smtp.adapter.ts:66`, `:70`). |
| V1.4.1, V1.4.3 | N/A | TypeScript and Dart are memory-safe; no native code of our own. |
| V1.4.2 | Met | Money is `BIGINT` minor units (AGENTS.md §5); integer inputs are bounded by DTO validators (`apps/api/src/modules/catalog/presentation/catalog.dto.ts:28`). |
| V1.5.1 | N/A | No XML from users. The only XML is parsed by the AWS SDK from our own object store. |
| V1.5.2 | Met | Only `JSON.parse`; untrusted bodies pass whitelisting DTOs (`apps/api/src/platform/http/validation.ts:32`). |

## V2 Validation and business logic

| Requirement | Result | Evidence or gap |
|---|---|---|
| V2.1.1 | Met | `docs/api-contracts.md` and the generated `packages/api-spec/openapi.json` state each field's shape. |
| V2.1.2, V2.1.3 | Met | `docs/business-rules.md`, the lifecycle documents, and typed policy limits (`apps/api/src/modules/configuration/domain/policy-registry.ts`, `policy-registry.spec.ts`). |
| V2.2.1 | Met | Global whitelist validation (`apps/api/src/platform/http/validation.ts:32`; e2e "validation failures return VALIDATION_FAILED"). A few list filters are read one by one and checked in the handler instead (`apps/api/src/modules/delivery/presentation/courier.controllers.ts`, `list`). |
| V2.2.2 | Met | All validation is in the API; the consoles are not a boundary (`apps/api/src/platform/http/configure-app.ts`, `configureApp`). |
| V2.2.3 | Met | `apps/api/test/integration/addresses.int-spec.ts`, `cart-quote.int-spec.ts`, `geo.int-spec.ts`. |
| V2.3.1 | Met | State machines with conditional updates; `apps/api/test/integration/order-lifecycle.int-spec.ts`, `lifecycle-invariants.int-spec.ts`. |
| V2.3.2 | Met | Policy limits enforced server-side; `apps/api/test/integration/policies.int-spec.ts`, `orders.int-spec.ts`. |
| V2.3.3 | Met | One transaction per business operation (AGENTS.md §2; `apps/api/test/integration/outbox.int-spec.ts`). |
| V2.3.4 | Met | Row locks and database guards on stock (`apps/api/src/modules/inventory/application/inventory.service.ts:118`; `apps/api/test/integration/reservation-guard.int-spec.ts`). |
| V2.4.1 | Met | **Fixed after the review:** Per account: signed-in changes a minute, and orders, support tickets, support messages and uploads an hour, counted in the database under a lock (`apps/api/src/platform/rate-limit/account-quota.ts`; `account-quotas.int-spec.ts`), over the existing per-address limits. Reads have the per-address limit only; the per-address and per-minute limits let requests through when Redis is down. |

## V3 Web frontend security

| Requirement | Result | Evidence or gap |
|---|---|---|
| V3.2.1 | Met | API answers are JSON with `nosniff` and a restrictive CSP from helmet (`apps/api/src/platform/http/configure-app.ts:51`); private downloads with a name are `attachment` (`apps/api/src/platform/storage/s3-object-storage.ts`, `presignGet`). |
| V3.2.2 | Met | React text rendering; no raw HTML sinks in `apps/*-web/src`. |
| V3.3.1 | Met | Session cookies are `Secure` with `__Host-` (`apps/merchant-web/src/server/api.ts`). Over HTTPS the language cookie is `__Host-dp_lang` with `Secure`; plain `dp_lang` only on local http (`src/i18n/locale.ts` of both consoles; `tests/unit/account.test.ts`). |
| V3.3.2, V3.3.3, V3.3.4 | Met | Session cookie: `SameSite=Strict`, `__Host-`, `HttpOnly`, sealed (`apps/merchant-web/src/server/api.ts:19`, `:24`, `session-crypto.ts`); admin-web is the same design. |
| V3.4.1 | Met | HSTS one year with subdomains on every site (`deploy/Caddyfile:28`). Configuration only: no live deployment was tested. |
| V3.4.2 | Met | Exact origin allow-list (`apps/api/src/platform/http/configure-app.ts:73`; e2e "CORS allows configured origins only"). |
| V3.4.3 | Met | Consoles send nonce-based `script-src` with `base-uri 'none'` and `object-src` (`apps/merchant-web/src/lib/csp.ts`, admin-web alike; `tests/e2e/csp.spec.ts`); the API sends `default-src 'none'; frame-ancestors 'none'; base-uri 'none'` (e2e, "lets no answer load, frame or rebase anything"). **Fixed 2026-12-26:** the files domain also sends `object-src 'none'` (`deploy/Caddyfile`). A PDF still opens under that policy in Chromium 159; Safari and Firefox were not tried |
| V3.4.4 | Met | `deploy/Caddyfile:29`; e2e "sets security headers and hides x-powered-by". |
| V3.4.5 | Met | `deploy/Caddyfile:30`; `apps/merchant-web/src/start.ts:25`. |
| V3.4.6 | Met | `frame-ancestors 'none'` from the consoles, the API (e2e, same test as V3.4.3) and the files domain (`deploy/Caddyfile`, checked with a throwaway Caddy). |
| V3.5.1, V3.5.2, V3.5.3 | Met | Consoles: CSRF middleware on every non-GET request plus `SameSite=Strict` (`apps/merchant-web/src/start.ts:11`). The API takes bearer tokens only, never cookies. |
| V3.5.4 | Met | API, admin, merchant and files each have their own hostname (`deploy/Caddyfile:37`, `:46`, `:57`, `:65`). |
| V3.5.5 | N/A | No `postMessage` use. |
| V3.7.1 | Met | React and Flutter only; no plug-ins. |
| V3.7.2 | Met | Consoles redirect only to their own routes. Links to other hosts are the storage download links the API issues (`apps/merchant-web/src/components/documents-card.tsx:103`). |

## V4 API and web service

| Requirement | Result | Evidence or gap |
|---|---|---|
| V4.1.1 | Met | Express JSON responses carry a UTF-8 charset; CSV declares `text/csv; charset=utf-8` (`apps/api/src/modules/ledger/presentation/audited-ledger-csv.ts:28`). |
| V4.1.2 | Met | **Fixed after the review:** Only the consoles and file reads redirect. Plain HTTP to the API domain, and anything but GET or HEAD on the files domain, answers 403 (`deploy/Caddyfile`; `deploy/maps/check-serving.sh`, "plain HTTP to the API is refused", run with the real proxy image on 2026-12-25). Not yet run on a server. |
| V4.1.3 | Met | The proxy replaces `X-Forwarded-For` and the API trusts only configured ranges (`deploy/compose.yaml:27`; `apps/api/src/platform/http/trust-proxy.spec.ts`, "a forged address before an untrusted hop is not believed"). |
| V4.2.1 | Met | Standard Caddy and Node HTTP parsers; neither is reconfigured. Not fuzzed. |
| V4.3.1, V4.3.2 | N/A | No GraphQL. |
| V4.4.1 | Met | Sockets go through the TLS proxy (`deploy/Caddyfile:37`); release builds of the apps require HTTPS (`packages/mobile-core/lib/src/config/api_config.dart:52`). |
| V4.4.2 | Met | **Fixed in this review.** A browser `Origin` outside the allow-list is refused at the handshake (`apps/api/src/platform/realtime/redis-io.adapter.ts:79`; `realtime.int-spec.ts`, "a browser may connect only from a configured origin, whatever it holds"). |
| V4.4.3, V4.4.4 | Met | One-time 30 s tickets issued to an authenticated session, stored hashed (`apps/api/src/modules/realtime/infrastructure/ticket-store.ts:23`; `realtime.int-spec.ts`, "a ticket connects once"). |

## V5 File handling

| Requirement | Result | Evidence or gap |
|---|---|---|
| V5.1.1 | Met | **Fixed after the review:** Types, extensions, sizes, checks and what happens to a refused or malicious file are documented ([`security.md`](security.md#file-uploads-and-downloads-asvs-511)). There is still no malware scan (V5.4.3). |
| V5.2.1 | Met | Size per purpose, signed into the upload URL (`apps/api/src/modules/files/domain/file-rules.ts:51`; `files.int-spec.ts`, "refuses wrong types, sizes and contents"). |
| V5.2.2 | Met | Signature check against the declared type; images are rewritten (`apps/api/src/modules/files/application/file.service.ts:240`). PDFs are checked by header only. |
| V5.2.3 | N/A | No archives are accepted or unpacked. |
| V5.3.1, V5.3.2 | Met | Server-generated keys; files are served by the object store, never executed (`apps/api/src/modules/files/domain/file-rules.ts`, `objectKeyFor`). |
| V5.4.1, V5.4.2 | Met | The client name is cleaned, never used as a path, and RFC 5987-encoded in `Content-Disposition` (`apps/api/src/platform/storage/s3-object-storage.ts`, `presignGet`). |
| V5.4.3 | Not met (Medium) | No antivirus scan. PDF documents from couriers and merchants are opened by staff. |

## V6 Authentication

| Requirement | Result | Evidence or gap |
|---|---|---|
| V6.1.1 | Met | `docs/adr/0006-identity-and-sessions.md` (lockout, rate limits, OTP limits). |
| V6.1.2, V6.2.11 | Met | The context words are documented in `docs/identity-and-access.md` and refused when a password is set: the platform's Arabic and English names from the branding, and the account's phone, email name and name parts of four characters or more (`apps/api/src/modules/identity/domain/password-policy.ts`; `account-security.int-spec.ts`). |
| V6.1.3 | Met | `docs/identity-and-access.md`, Part A (login, reset, invitations). |
| V6.2.1 | Met | Minimum 10 (`apps/api/src/modules/identity/domain/password-policy.ts:5`). |
| V6.2.2 | Met | Change password in both consoles and both apps over `POST /me/password` (`src/routes/_authed/account.tsx`; `packages/mobile-core/lib/src/account/security_screen.dart`, `account_security_test.dart`). The browser journey is written and has not been run. |
| V6.2.3 | Met | `apps/api/src/modules/identity/application/account.service.ts:83`. |
| V6.2.4 | Met | 10,000 common passwords of at least the minimum length, in any letter case (`apps/api/src/modules/identity/domain/common-passwords.ts`, `identity-domain.spec.ts`). |
| V6.2.5 | Met | No composition rules (`apps/api/src/modules/identity/domain/password-policy.ts:18`). |
| V6.2.6 | Met | `apps/admin-web/src/routes/login.tsx:87`; `apps/customer-mobile/lib/shared/widgets/form_parts.dart:112`. |
| V6.2.7 | Met | No paste handlers; `autocomplete` hints are set (`apps/admin-web/src/routes/login.tsx:89`). |
| V6.2.8 | Met | Passed unmodified to Argon2id (`apps/api/src/modules/identity/presentation/identity.dto.ts:32`, `apps/api/src/modules/identity/infrastructure/password-hasher.ts:8`). |
| V6.2.9 | Met | Up to 128 (`apps/api/src/modules/identity/domain/password-policy.ts:6`). |
| V6.2.10 | Met | No rotation or expiry of passwords exists. |
| V6.2.12 | Not met (Low) | Only the bundled list of 10,000, taken from leaked data (`apps/api/src/modules/identity/domain/common-passwords.ts`); no full breached-password set or service. Accepted until after the pilot (D-118). |
| V6.3.1 | Met | Progressive lockout and per-IP and per-identifier limits (`apps/api/src/modules/identity/domain/client-policy.ts`; `identity.int-spec.ts`). Sign-in, invitation acceptance and every check of the current password (password, phone or email change, password step-up) count the attempt before verifying it, so parallel guesses cannot exceed the limit (`apps/api/src/modules/identity/application/password-attempts.service.ts`; `account-security.int-spec.ts`). |
| V6.3.2 | Met | No built-in account; the first admin is created explicitly (`apps/api/src/cli/bootstrap-admin.ts`); demo seeds refuse production (`apps/api/src/cli/seed-demo-store.ts:44`). |
| V6.3.3 | Not met (High) | Multi-factor is required for platform staff and for merchant owners (enforced where owner rights are used; `owner-second-factor.int-spec.ts`), and offered to other merchant members. Courier and customer accounts are not required to have one; an account that has a factor is asked for it in the mobile apps too. A first enrolment is proved by the password alone: whoever knows the password of an owner who has not enrolled can enrol their own authenticator. The mitigation is notice: the holder is told in the app and by email, or SMS without one, when a factor is added or turned off (in the app when recovery codes are replaced), and a super administrator can remove a factor that is not theirs. |
| V6.3.4 | Met | Pathways are listed in `docs/identity-and-access.md`; all password checks share `checkPassword` (`apps/api/src/modules/identity/application/auth.service.ts:190`). |
| V6.4.1 | Met | Invitation tokens are 256-bit and expire (`apps/api/src/modules/merchants/application/membership.service.ts:126`, `:128`); staff get an unusable random password (`apps/api/src/modules/identity/application/admin-users.service.ts:87`). |
| V6.4.2 | Met | No hints or security questions. |
| V6.4.3 | Met | Reset revokes every session and leaves MFA in place (`apps/api/src/modules/identity/application/account.service.ts:165`; `identity.int-spec.ts`, "password reset via OTP revokes all sessions"). |
| V6.4.4 | Met | A super administrator resets a lost factor after checking identity (in person, known manager or onboarding documents), never their own; audited, every session ends and the person is told (`apps/api/src/modules/identity/application/admin-users.service.ts`; `owner-second-factor.int-spec.ts`; `docs/runbooks/support-procedures.md`). That the check was really made rests on the procedure. |
| V6.5.1 | Met | TOTP step used once (`apps/api/src/modules/identity/application/mfa.service.ts:217`); challenges consumed once; `identity.int-spec.ts`, "MFA codes cannot be replayed". |
| V6.5.2 | Met | **Fixed after the review:** Recovery codes are Argon2id, a random salt each, over their keyed HMAC (`apps/api/src/modules/identity/application/mfa.service.ts`; `identity.int-spec.ts`, "MFA codes cannot be replayed and repeated failures revoke the session"). Codes issued before this change stay as HMAC until replaced; no deployment holds any. One-time SMS and email codes are not lookup secrets. |
| V6.5.3, V6.5.4 | Met | CSPRNG: `apps/api/src/common/security/codes.ts:5`, `apps/api/src/modules/identity/application/mfa.service.ts:45`, `:73`. |
| V6.5.5 | Not met (Low) | Codes live 10 minutes (`apps/api/src/modules/identity/application/verification.service.ts:21`), but TOTP accepts one step either side, about 90 s (`apps/api/src/modules/identity/application/mfa.service.ts:289`). Accepted by the owner: a phone clock slightly off must not lock people out (D-117). |
| V6.6.1 | Not met (Low) | SMS codes are used for verification and reset; no stronger alternative is offered to phone accounts and the risk is not explained to them. Accepted until after the pilot (D-118). |
| V6.6.2, V6.6.3 | Met | Codes are bound to one challenge with five attempts (`apps/api/src/modules/identity/application/verification.service.ts:22`, `:126`). |
| V6.8.1, V6.8.2, V6.8.3, V6.8.4 | N/A | No external identity provider. |

## V7 Session management

| Requirement | Result | Evidence or gap |
|---|---|---|
| V7.1.1 | Met | Lifetimes per application, decision D-002c in `docs/open-decisions.md`; `apps/api/src/config/env.spec.ts`, "uses the approved D-002c session defaults". No NIST 800-63B deviation statement. |
| V7.1.2 | Met | **Fixed after the review:** Documented: no maximum, and what limits sessions ([`identity-and-access.md`](identity-and-access.md)). The owner confirmed it (D-096). |
| V7.1.3, V7.6.1, V7.6.2 | N/A | No federation or single sign-on. A session is created only by an explicit sign-in. |
| V7.2.1 | Met | `apps/api/src/modules/identity/presentation/auth.guards.ts:63`. |
| V7.2.2, V7.2.3 | Met | Signed access JWT plus 256-bit random refresh token (`apps/api/src/modules/identity/infrastructure/security-crypto.ts`, `generateOpaqueToken`). |
| V7.2.4 | Met | Each sign-in issues a new session and ends the one whose current refresh token the client sends, for the same account and application (`account-security.int-spec.ts`, "signing in again from the same client"). The consoles send it; the apps sign in only after discarding their tokens. |
| V7.3.1, V7.3.2 | Met | Idle and absolute limits (`apps/api/src/modules/identity/application/session.service.ts:276`, `:342`). |
| V7.4.1 | Met | Checked in PostgreSQL on every request (`apps/api/src/modules/identity/application/session.service.ts:147`; `identity.int-spec.ts`, "logout revokes the access token immediately"). |
| V7.4.2 | Met | Suspension revokes all sessions (`apps/api/src/modules/identity/application/admin-users.service.ts:120`). There is no account deletion. Losing a role ends that application's sessions (`role-revocation.int-spec.ts`). |
| V7.4.3 | Met | Password and identifier changes end the other sessions; turning MFA on offers to (`endOtherSessions`, ticked in the consoles; `account-security.int-spec.ts`). |
| V7.4.4 | Met | `apps/merchant-web/src/routes/_authed.tsx` (header button), `apps/customer-mobile/lib/features/home/home_screen.dart:43`, `apps/courier-mobile/lib/features/work/work_screen.dart:73`. |
| V7.4.5 | Met | **Fixed after the review:** Staff end one account's sessions (`users.suspend`, step-up); `sessions:revoke-all` ends every account's (`apps/api/src/modules/identity/application/all-sessions-revocation.ts`; `account-security.int-spec.ts`; [support procedures](runbooks/support-procedures.md)). |
| V7.5.1 | Met | Enrolment and phone or email changes need a recent proof, with the second factor where one exists; the former contact is told (`apps/api/src/modules/identity/presentation/me.controller.ts`; `owner-second-factor.int-spec.ts`, `transactional-email.int-spec.ts`). The notice reaches a former phone only where an SMS provider is configured. A password change asks for the current password, not the second factor. |
| V7.5.2 | Met | **Fixed after the review:** People see their sessions and end any of them after a fresh proof (`apps/api/src/modules/identity/presentation/me.controller.ts`; `account-security.int-spec.ts`, "asks for a recent proof, then ends it"; consoles and apps ask for it). |

## V8 Authorization

| Requirement | Result | Evidence or gap |
|---|---|---|
| V8.1.1 | Met | `docs/authorization.md`, `docs/identity-and-access.md` Part B. |
| V8.1.2 | Met | **Fixed 2026-12-26:** [`field-access.md`](field-access.md) says who reads and writes each personal and secret field. `pnpm openapi:lint` fails when a field with such a name is added without a rule (`scripts/check-docs-coverage.mjs`) |
| V8.2.1 | Met | `authorization-routes.int-spec.ts`, "the matrix lists every authenticated route with the permission the guard enforces". |
| V8.2.2 | Met | `authorization-ownership.int-spec.ts`; gaps are listed in the "Not proven" column of `docs/authorization.md`. |
| V8.2.3 | Met | Unknown input fields are rejected (`apps/api/src/platform/http/validation.ts:32`); responses are explicit DTO mappings (`apps/api/src/modules/identity/application/account.service.ts`, `getProfile`). |
| V8.3.1 | Met | Guards and services (`apps/api/src/modules/identity/presentation/auth.guards.ts:101`). |
| V8.4.1 | Met | `authorization-ownership.int-spec.ts` ("merchant B cannot … of merchant A"), `market-isolation.int-spec.ts`. |

## V9 Self-contained tokens

| Requirement | Result | Evidence or gap |
|---|---|---|
| V9.1.1, V9.1.2, V9.1.3 | Met | EdDSA only, keys from configuration, `kid` looked up locally (`apps/api/src/modules/identity/infrastructure/access-token.service.ts:96`). |
| V9.2.1, V9.2.2, V9.2.3, V9.2.4 | Met | `exp`, `typ=at+jwt`, issuer and audience are verified (`apps/api/src/modules/identity/infrastructure/access-token.service.ts:97`–`:99`); one audience. |

## V10 OAuth and OIDC

| Requirement | Result | Evidence or gap |
|---|---|---|
| V10.1.1 – V10.7.3 (29) | N/A | The platform is no OAuth authorization server, resource server for third-party tokens, or OIDC relying party: sign-in is its own (ADR-0006, `docs/open-decisions.md` D-002 "no custom OAuth2/OIDC server"), and no code handles an authorization flow. The one OAuth use is inside `firebase-admin`, which gets Google tokens with a service account (`apps/api/src/modules/notifications/infrastructure/fcm-push.provider.ts:23`); the SDK runs that exchange. |

## V11 Cryptography

| Requirement | Result | Evidence or gap |
|---|---|---|
| V11.1.1 | Met | **Fixed after the review:** Key management policy following NIST SP 800-57 ([`cryptography.md`](cryptography.md)). The owner approved its rotation periods (D-097). |
| V11.1.2 | Met | **Fixed after the review:** Inventory of keys, algorithms, hashes and certificates, with what each may and may not protect ([`cryptography.md`](cryptography.md)). |
| V11.2.1 | Met | Node `crypto`, `jose`, `argon2`, `otpauth`. |
| V11.2.2 | Met (after this review) | Ciphertexts carry a key id, previous keys are read, and a command re-encrypts and checks (`apps/api/src/common/security/secret-box.ts`, `apps/api/src/platform/key-rotation/key-rotation.service.ts`, [ADR-0044](adr/0044-encryption-key-rotation.md), [runbook](runbooks/key-rotation.md)). Not yet run on a deployment. |
| V11.2.3, V11.6.1 | Met | AES-256, SHA-256, Ed25519; keys from the CSPRNG (`apps/api/src/cli/generate-secrets.ts`). TOTP uses HMAC-SHA1 as authenticator apps require (`apps/api/src/modules/identity/application/mfa.service.ts`, `totp`). |
| V11.3.1, V11.3.2, V11.3.3 | Met | AES-256-GCM (`apps/api/src/common/security/secret-box.ts:6`). **Fixed in this review:** decryption accepted a tag cut to 4 bytes; it now requires 16 (`secret-box.ts:23`, `secret-box.spec.ts`; both consoles' `session-crypto.ts:41`, `session-crypto.test.ts`). |
| V11.4.1, V11.4.3 | Met | SHA-256 and HMAC-SHA256 (`apps/api/src/common/security/codes.ts:16`). |
| V11.4.2 | Met | Argon2id, m=19 MiB, t=2 (`apps/api/src/modules/identity/infrastructure/password-hasher.ts:8`). |
| V11.4.4 | N/A | No key is derived from a password. |
| V11.5.1 | Met | **Fixed after the review:** Tokens are 256-bit (`apps/api/src/modules/realtime/infrastructure/ticket-store.ts:23`) and MFA recovery codes are 112 bits (D-117; `apps/api/src/modules/identity/application/mfa.service.ts`, `newRecoveryCodes`; `identity.int-spec.ts`). Codes of 40 bits issued before stay usable until replaced; no deployment holds any. |

## V12 Secure communication

| Requirement | Result | Evidence or gap |
|---|---|---|
| V12.1.1, V12.1.2 | Met | Caddy 2.11 default TLS versions and suites; nothing overrides them (`deploy/Caddyfile:3`, `deploy/compose.yaml` image). Not scanned on a live deployment. |
| V12.1.3 | N/A | No client certificates. |
| V12.2.1, V12.2.2 | Met | TLS at the proxy with Let's Encrypt (`deploy/Caddyfile:2`); HTTPS enforced for storage and console URLs (`apps/api/src/config/env.ts:403`) and in release apps. `TLS=internal` is for trials only. |
| V12.3.1, V12.3.3 | Not met (Medium) | Proxy to API and consoles, consoles to API, and API to PostgreSQL, Redis and storage are plaintext inside the deployment; topology B relies on a private network or WireGuard (`docs/runbooks/deploy-vps.md:17`). |
| V12.3.2 | Met | Outbound HTTPS and SMTP use Node's default certificate checks; `rejectUnauthorized` is never disabled. |
| V12.3.4 | N/A | No TLS between internal services (see 12.3.3). |

## V13 Configuration

| Requirement | Result | Evidence or gap |
|---|---|---|
| V13.1.1 | Met | `docs/integrations.md`, `docs/deployment.md`. |
| V13.2.1 | Not met (Low) | Services authenticate with long-lived passwords and keys (`deploy/compose.data.yaml:40`). |
| V13.2.2 | Met | The database runtime role is restricted (ADR-0007). **Fixed 2026-12-26:** the application's storage login reads, writes and lists its two buckets only, and its Redis login has no administration commands (`deploy/compose.data.yaml`). `deploy/check-data-services.sh` proves what each may do and runs in CI; the integration suite passes with logins limited this way |
| V13.2.3 | Met | Deployed environments refuse the example credentials (`apps/api/src/config/env.ts:407`; `env.spec.ts`, "forbids placeholder credentials"). |
| V13.2.4 | Met | The destinations are listed, each fixed in code or set by the operator, and the one an administrator can set (SMTP) is limited by an allow-list ([`security.md`](security.md#outbound-connections-the-allow-list-asvs-1324)). |
| V13.2.5 | Not met (Low) | No egress allow-list at the network level; it needs the server. |
| V13.3.1 | Not met (Medium) | Secrets are files on the server (`deploy/compose.yaml:65`), not a secrets manager. None is in source or images (see the secret scan). |
| V13.3.2 | Met | One env file per service, so no container holds another's secrets (`deploy/compose.yaml:65`, `:84`). |
| V13.4.1 | Met | `.dockerignore:6`. |
| V13.4.2 | Met | Production refuses Swagger and development providers (`apps/api/src/config/env.ts:292`, `:299`, `:313`; `env.spec.ts`). |
| V13.4.3 | Met | The API serves no static directory; the consoles serve only built assets (`infrastructure/docker/web/serve.mjs`). |
| V13.4.4 | Met | e2e "sets security headers and hides x-powered-by" asserts TRACE answers 404. |
| V13.4.5 | Met | Swagger off in production (`apps/api/src/config/env.ts:292`). The public health routes return only up/down (`apps/api/src/platform/health/health.controller.ts`). |

## V14 Data protection

| Requirement | Result | Evidence or gap |
|---|---|---|
| V14.1.1, V14.1.2 | Met | Data is classified into four levels with requirements for each ([`data-protection.md`](data-protection.md)). The owner confirmed the levels (D-098). |
| V14.2.1 | Not met (Low) | **Fixed 2026-12-26 in the browser:** the consoles send staff search text in the request body (`search-urls.test.ts`; `later-orders.spec.ts`). Left: the console server still passes it to the API as `?q=` inside the deployment. Neither the API log nor the proxy log keeps query strings (`apps/api/src/platform/logging/redact-search.ts`, `deploy/Caddyfile:11`) |
| V14.2.2 | Met | **Fixed in this review** for the API: `Cache-Control: no-store` unless a route sets its own (`apps/api/src/platform/http/configure-app.ts:55`; e2e "forbids caching of every answer"). No caching proxy is configured. |
| V14.2.3 | Met | No analytics or tracker in the consoles or apps. |
| V14.2.4 | Not met (Low) | The levels are now documented ([`data-protection.md`](data-protection.md)), and its table lists where they do not hold: retention periods, staff searches in URLs, encryption at rest, unscanned PDFs. |
| V14.3.1 | Met | **Fixed after the review:** consoles load `/login` afresh on sign-out and clear their query cache; the customer app clears recent searches (`apps/admin-web/src/routes/_authed.tsx`, `login.tsx`, merchant-web alike; `apps/customer-mobile/test/search_test.dart`, "a session that ended leaves no searches behind"). The courier app forgets its last incident report (D-095; `apps/courier-mobile/test/evidence_test.dart`, "signing out forgets the last incident report"). |
| V14.3.2 | Met | **Fixed after the review:** API answers (14.2.2), console pages, server functions and CSV downloads, and private signed downloads send `no-store` (`apps/api/src/platform/storage/s3-object-storage.ts`, `presignGet`; `files.int-spec.ts`). Public files are cacheable on purpose. |
| V14.3.3 | Met | Tokens are in an HttpOnly cookie (web) or secure storage (`packages/mobile-core/lib/src/auth/token_store.dart:51`); browser storage holds only a sound preference (`apps/merchant-web/src/lib/chime.ts:43`). |

## V15 Secure coding and architecture

| Requirement | Result | Evidence or gap |
|---|---|---|
| V15.1.1, V15.2.1 | Not met (Medium) | No documented remediation time frames, so conformance cannot be shown. The one open advisory is `cron-parser` (ADR-0002, T-SEC-004 addendum). |
| V15.1.2 | Not met (Low) | The lockfiles pin everything. The image release workflow attaches an SBOM to each image (`.github/workflows/release-images.yml`), but it has never run, and CI's audit is report-only. A complete inventory includes the Android (Gradle) libraries, which needs an Android build environment |
| V15.1.3 | Met | **Fixed after the review:** Heavy functions, what stops overuse and how answers stay within client timeouts are listed ([`security.md`](security.md#resource-demanding-functions-asvs-1513)). No load test on a server. |
| V15.2.2 | Met | Body limits (`apps/api/src/platform/http/configure-app.ts:13`), image pixel cap (`apps/api/src/modules/files/domain/image-clean.ts:18`), queued jobs, provider timeouts (`apps/api/src/modules/communications/infrastructure/sms-http.ts:26`), socket limits (`apps/api/src/modules/realtime/presentation/realtime.gateway.ts:16`). |
| V15.2.3 | Met | The image drops sources and tests (`apps/api/Dockerfile:32`); development providers and seeds refuse production (`apps/api/src/cli/seed-demo-courier.ts:33`). |
| V15.3.1 | Met | Explicit selects and response mapping (`apps/api/src/modules/identity/application/account.service.ts`, `getProfile`, `listSessions`). |
| V15.3.2 | Met | `apps/api/src/modules/communications/infrastructure/sms-http.ts:25`. |
| V15.3.3 | Met | `apps/api/src/platform/http/validation.ts:32`. |
| V15.3.4 | Met | `apps/api/src/platform/http/trust-proxy.spec.ts`. |
| V15.3.5, V15.3.6, V15.3.7 | Met | Strict TypeScript, `no-explicit-any`, whitelisted DTOs that reject arrays or objects where a scalar is declared (`apps/api/src/platform/http/validation.ts:32`). |

## V16 Security logging and error handling

| Requirement | Result | Evidence or gap |
|---|---|---|
| V16.1.1 | Met | **Fixed after the review:** Log inventory: sources, events, format, storage, retention and access ([`logging.md`](logging.md)). |
| V16.2.1 | Met | **Fixed after the review:** Lines carry time, request id, route and, once signed in, `userId` and `sessionId` (`apps/api/src/modules/identity/presentation/auth.guards.ts`, `apps/api/src/platform/logging/logging.module.ts`; `security-logging.int-spec.ts`). |
| V16.2.2 | Not met (Low) | Pino timestamps are epoch UTC; time synchronisation of the hosts is not documented. |
| V16.2.3 | Met | **Fixed after the review:** Every destination is in the inventory ([`logging.md`](logging.md)); no other exists. |
| V16.2.4 | Met | Structured JSON (`apps/api/src/platform/logging/logging.module.ts`). |
| V16.2.5 | Met | API redaction is tested (`apps/api/src/platform/logging/redaction.spec.ts`). The proxy log drops query strings, credentials, cookies, `Referer` and `Location` (`deploy/Caddyfile:11`; tried with caddy 2.11.9, no automated test). |
| V16.3.1 | Met | **Fixed after the review:** Sign-ins, failures, lockout, MFA and step-up are audited with the factor; refreshes and socket admissions are security log lines; refusals are logged (16.3.2) (`security-logging.int-spec.ts`; `apps/api/src/modules/identity/application/auth.service.ts`). |
| V16.3.2 | Met | **Fixed after the review:** 401, 403, failed second factor, ownership refusals, signed-in 404s (which include ownership filters written in a query) and refused sockets are logged and counted (`apps/api/src/platform/observability/security-events.ts`; `security-events.spec.ts`; `security-logging.int-spec.ts`). Above the per-minute budget only the ordinary request line is written. |
| V16.3.3 | Met | **Fixed after the review:** The events are documented ([`logging.md`](logging.md)); refused input, rules and state, and limit hits are logged (`security-events.spec.ts`; `security-logging.int-spec.ts`). |
| V16.3.4 | Met | `apps/api/src/platform/http/global-exception.filter.ts:32`. |
| V16.4.1 | Met | Pino JSON encoding; inbound request ids must be UUIDs (`apps/api/src/platform/http/request-id.ts:21`). |
| V16.4.2 | Not met (Low) | Audit rows are append-only in the database (`apps/api/prisma/migrations/20261124173311_platform_foundation/migration.sql:117`); container log files are not protected against the host administrator. |
| V16.4.3 | Not met (Medium) | Logs are not shipped to a separate system, and nothing alerts on them. |
| V16.5.1 | Met | `apps/api/src/platform/http/error-mapping.ts:59`; e2e "unexpected errors return INTERNAL_ERROR without leaking details". |
| V16.5.2 | Met | Timeouts, outbox retries and Redis outage behaviour (`identity.int-spec.ts`, "auth works without Redis"; `apps/api/src/platform/rate-limit/rate-limit.ts:206`). |
| V16.5.3 | Met | Transactions roll back; authentication fails closed (`apps/api/src/modules/identity/presentation/auth.guards.ts:63`). |

## V17 WebRTC

| Requirement | Result | Evidence or gap |
|---|---|---|
| V17.1.1, V17.2.1, V17.2.2, V17.2.3, V17.2.4, V17.3.1, V17.3.2 | N/A | No WebRTC, TURN, media server or signaling: no such dependency or code in any app. Realtime is Socket.IO notifications. |


## Secret scan

`node scripts/secret-scan.mjs` reads the tracked files and every commit reachable from the branch (1,464 files, 298 commits at the time). It reports the rule, file, line and length, never the value; `--all` also lists matches marked as not real.

- No `.env`, key or certificate file was ever committed.
- Eleven matches needed reading. All are test fixtures or placeholders: CI and `.env.test.example` keys that decode to readable fixture text, placeholder passwords in `deploy/env/*.example`, made-up strings in tests, and two Dart lines that are class names.
- A pattern scan finds only the formats it knows. It does not replace a maintained scanner in CI or GitHub secret scanning.

## Dependencies

pnpm itself was updated to 12.30.1 on 2026-12-26 for a critical advisory (GHSA-jg5c-8mvg-5wph, ADR-0002). `pnpm audit --prod` reports one moderate advisory, `cron-parser` 4.9.0 under BullMQ 5 (GHSA-r9w7-75q6-r884). The only expression it parses is the operator's `RETENTION_SCHEDULE_CRON`; see the addendum in ADR-0002. Development dependencies were not audited.
