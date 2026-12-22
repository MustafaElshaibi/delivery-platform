# ADR-0006: In-app identity, sessions, and authorization

- **Status:** Accepted. Implements D-002 (Option A) and D-017, as approved 2026-11-24.
- **Date:** 2026-11-24 (session 3)
- **Code:** `apps/api/src/modules/identity/`. Tests: `test/integration/identity.int-spec.ts`, `src/modules/identity/domain/identity-domain.spec.ts`

## Decision

| Concern | Implementation |
|---|---|
| Passwords | Argon2id, m = 19 MiB, t = 2, p = 1 (OWASP). Hashes are upgraded on login when parameters change (`needsRehash`). Policy: 10–128 characters, common passwords blocked, and the password may not contain the account's own phone or email. |
| Identifiers | Phones are normalised to E.164 with `libphonenumber-js/max` (default region `YE`), and emails are lower-cased. Both are unique and backed by DB CHECK constraints. Customers and couriers log in with phone; merchant and admin staff with email. |
| Access token | JWT with EdDSA (Ed25519) via `jose`, TTL 10 min (configurable). Claims are only `sub` and `sid`, plus `iss`, `aud`, `typ=at+jwt` and `kid`. |
| Authorization source | **No authorization cache.** Every request re-reads the session, the user's status and current roles from PostgreSQL in one indexed query. Revocation, suspension and role changes therefore apply on the **next request**, with zero staleness and no Redis dependency. |
| Refresh token | Opaque 256-bit value, stored as SHA-256. It is rotated on every use: the claim and the replacement commit in one transaction. Reuse of a consumed token, or losing a concurrent refresh race, revokes the whole session (the family) and is audited. |
| Session expiry | Absolute and idle limits per client type (D-002c defaults, configurable through env). Idle time is measured from the last refresh. |
| Lockout | Progressive and stored in the DB: lock for 2^(n−5) min after the fifth failure, capped at 60 min. **Wrong MFA codes count toward the same account counter**, which is cleared only when the login is complete, so a fresh login does not reset the second-factor budget. When the account locks, every session still waiting for MFA is revoked. Login errors are generic, and timing is equalised by verifying against a dummy hash when the account is unknown. |
| OTP | Verification challenges for phone or email verification, password reset, and phone or email change. **The worker generates the code at send time and stores only its HMAC-SHA256**, keyed by `OTP_HMAC_SECRET` and bound to the challenge id. Limits, all enforced in PostgreSQL: TTL 10 min, 5 attempts, 60 s resend cooldown, 5 per hour per user and purpose. |
| OTP delivery | The `OtpSender` port has a `DevOtpSender` that writes to Redis key `dev:otp:<id>`. It is refused by config validation **and** at runtime in production. With `OTP_PROVIDER=disabled`, sends fail visibly. A real provider waits on D-019. |
| Phone ownership | Only a delivered code proves ownership: verification, a phone change, or a password reset by SMS. An admin cannot mark a phone verified (D-002b recommendation). |
| Password reset | Always answers 202 with a request id, whether or not the account exists. Confirming sets the new password, clears the lockout, revokes **all** sessions, and is audited. |
| Changes | A password change or a phone/email change requires the current password, re-verification of the new identifier, and revokes all **other** sessions. |
| MFA | TOTP (RFC 6238) with AES-256-GCM encrypted secrets (`MFA_ENCRYPTION_KEY`). Replay is blocked by storing the last accepted step. 10 single-use recovery codes are HMAC'd. Five failures revoke the session. Platform staff are held in `ENROLLMENT_REQUIRED` until they enroll, when `ADMIN_MFA_REQUIRED=true`, which config forces outside dev and test. |
| RBAC | Account roles are CUSTOMER and COURIER. Platform roles are SUPER_ADMIN, OPS_ADMIN, FINANCE and SUPPORT. Permissions are code constants, and guards check **permissions**, never role names. Merchant roles and branch scoping arrive with `merchant_members` in Phase 3 (T-AUTH-006). |
| Escalation rules | Granting a platform role needs `roles.platform.manage` (SUPER_ADMIN only). Nobody can change their own roles or status. Acting on a staff account needs `roles.platform.manage`. The last active SUPER_ADMIN cannot be removed or suspended; this check is serialised with an advisory lock. |
| Provisioning | `admin:bootstrap` creates the **first** SUPER_ADMIN from `BOOTSTRAP_ADMIN_PASSWORD`, read from the environment and never from argv. It refuses if any SUPER_ADMIN exists and is audited. Further staff go through `POST /admin/staff`, which creates the account without a usable password; the person sets one through the password-reset flow, which also proves control of the email. |
| Rate limits | Per-IP Redis limits: global, plus a stricter `auth` limit with a 5 min block. These **fail open** when Redis is down, with no delay: a disconnected client is skipped immediately and each check is capped at 150 ms (tested). The CGNAT and proxy caveat is risk R-16. Every protection that must not fail open (lockout, OTP and MFA limits) lives in PostgreSQL. |
| Lost role | Taking a role away revokes, in the same transaction, the sessions of every application the account may no longer use; login and refresh apply the same rule (T-SEC-004). |
| Audit | Recorded events: registration, login success and failure, lockout, refresh reuse, session revocation, password change and reset, identifier confirmation, MFA enable/verify/recovery, staff creation, suspension and activation, role grant and revoke, and admin viewing an account. Phones and emails are masked, and no secrets are recorded. |
| Events | `identity.sessions_revoked` and `identity.user_suspended` are emitted through the outbox, for Socket.IO disconnection in Phase 5. |

## Signing-key rotation

1. Run `pnpm --filter @dp/api secrets:generate` and store the new `JWT_KEY_ID` and `JWT_PRIVATE_KEY`.
2. Add the **old** public key to `JWT_PREVIOUS_PUBLIC_KEYS` as `[{ "kid": "<old kid>", "publicKey": "<base64 SPKI PEM>" }]`, then deploy.
3. After one access-token TTL (10 min), remove the old key. Refresh tokens are opaque and unaffected.
4. **Emergency** (key leaked): deploy the new key **without** adding the old one. All access tokens become invalid immediately, and clients refresh.

## Migration path to an external IdP

Access tokens are standard JWTs and authorization reads the database. Moving to OIDC means verifying the IdP's JWTs in `AccessTokenService` and mapping `sub` to `users.id`. Sessions and refresh tokens would then belong to the IdP. Nothing outside the identity module depends on how a login happens.

## Consequences

- **Per-request cost.** One indexed primary-key query per authenticated request, which is acceptable at MVP scale. A cache can be added later, but only with explicit invalidation on revoke, suspend and role change, and a documented maximum staleness.
- **Strict reuse detection.** A mobile client that retries a refresh after a lost response gets logged out. This is accepted for security and documented for app developers (single-flight refresh, T-MOBILE-002). A short grace window would avoid the logout but is less strict; the owner may still choose it.
- **ESM compatibility.** `@nestjs/throttler` 6.8 is CommonJS and incompatible with ESM Jest on NestJS 12, so rate limiting is an in-house guard of about 120 lines in `platform/rate-limit/rate-limit.ts`.
- **Not yet built:**
  - the web BFF cookie session with CSRF (T-AUTH-010, with merchant-web or admin-web);
  - Socket.IO handshake auth (T-RT-001);
  - merchant memberships (T-AUTH-006);
  - mobile secure storage (Flutter is blocked);
  - a real OTP provider (D-019).


## Amendment (session 15, DC-002)

Permissions are no longer the account's roles alone: a session carries only the permissions its application may use (`permissionsForSession`). The client type stored on the session at sign-in decides this, and refresh keeps it. See `docs/identity-and-access.md`, "Application-scoped sessions".
