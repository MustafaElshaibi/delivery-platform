# Identity and access: authentication and authorization

> **Status:** **[Implemented]** for the API: authentication, sessions, OTP verification, password reset/change, phone/email change, MFA, platform RBAC, admin user management, rate limits. The authoritative design is in [ADR-0006](adr/0006-identity-and-sessions.md). Still **[Planned]**: merchant memberships and branch scoping (T-AUTH-006, Phase 3), the web BFF cookie session with CSRF (T-AUTH-010), Socket.IO auth (T-RT-001), mobile sign-in screens (T-MOBILE-002; the mobile session layer with secure storage and single-flight refresh exists since session 18, ADR-0013), and a real SMS/email provider (D-019).
>
> **Session revocation and staleness (answer to the session-2 review):** there is no authorization cache. Every request re-reads the session, user status and roles from PostgreSQL, so revocation, suspension and role changes apply to the very next request. This works when Redis is down, because Redis is used only for rate limits: general limits fail open, and auth limits fall back to a bounded in-process limiter (session 10). Open sockets are disconnected through the `identity.sessions_revoked` and `identity.user_suspended` outbox events (consumer T-RT-001).
## Part A: Authentication (recommended design, Option A in D-002)

| Concern | Design |
|---|---|
| Identifiers | Customers and couriers use a phone number (E.164, unique). Merchant and admin users use email (citext, unique) plus phone. |
| Passwords | Argon2id (`argon2` package; memory ≥ 19 MiB, t = 2 per OWASP). Minimum 8 characters, checked against a breached-password list where feasible. |
| Access token | JWT signed with EdDSA through `jose`. TTL 10 min. Claims `iss`, `aud`, `sub`, `sid`, `roles`, `iat`, `exp`. The signing key comes from the secret store, and the key ID (`kid`) supports rotation. |
| Refresh token | 256-bit opaque random value, stored as a SHA-256 hash in `user_sessions`. Rotated on every use. Reuse of an old token revokes the whole session family. TTLs are in D-002c. |
| Session check | Every request verifies the JWT, then loads the `sid` session, user status and roles from PostgreSQL. There is **no cache** (ADR-0006). |
| Mobile storage | `flutter_secure_storage` (Keychain and Keystore). Tokens are never logged. |
| Web | The TanStack Start BFF keeps tokens server-side and gives the browser an HttpOnly, Secure, SameSite=Lax session cookie. CSRF is handled with double-submit or origin checks on mutations. NestJS still authorizes every call, because the BFF is not a security boundary (plan §18.4). |
| OTP | 6 digits, hashed, 5-minute TTL, at most 5 attempts, resend cooldown, per-phone and per-IP rate limits. Never logged (plan §17.3). The provider is pending D-019, so non-production uses a dev OTP sink. |
| Recovery | Password reset via SMS OTP (customers and couriers) or email link (merchant and admin users). The response is identical whether or not the account exists. |
| Brute force | Per-account and per-IP throttling with exponential delay. Login errors are generic (`INVALID_CREDENTIALS`). |
| MFA | TOTP, required of platform staff (D-002d) and merchant owners (D-061a), offered to other merchant members. Fresh proof to change it; reset by a super admin (D-061c). ADR-0047. |
| Merchant invitations, existing accounts (session 27, ADR-0020) | A second public route checks passwords: `POST /merchant-invitations/existing-account/code`. It uses the same check as login (`AuthService.checkPassword`): generic `INVALID_CREDENTIALS`, equalised timing, failures counted toward the same lockout. It never clears the failure counter, because it is not a completed login, and it issues no session. The invitation token is checked before any password work. It is followed by a code with its own purpose, `ACCEPT_INVITATION`, sent to the invited email: such a code cannot be confirmed through `/me/verifications`, and other codes cannot accept an invitation. Accepting marks the email verified. TOTP is not asked here (no session is created; merchant-web sign-in still enforces MFA). |
| Password lockout (T-SEC-007) | Five failures lock the account for a minute, doubling to an hour. Sign-in, invitation acceptance and every check of the current password share it (`PasswordAttempts`), and an attempt is counted before it is verified, so parallel guesses cannot exceed the limit; a right password gives it back. So more than five sign-ins of one account verifying at the same instant are refused too. A locked account gets the usual `INVALID_CREDENTIALS` and keeps its sessions. Only a completed sign-in or a reset clears the counter (step-up also does). |
| Context words (ASVS 6.1.2, T-SEC-007) | A password being set must not contain, ignoring case and combining marks: the platform's Arabic or English name (from the branding, also written without spaces), or the account's phone number, email name, or any part of the display name. Words shorter than four characters are not checked. Existing passwords stay valid. |
| Ending sessions (T-SEC-007) | Turning MFA on can end the other sessions (`endOtherSessions`, ticked in the consoles). Staff with `users.suspend` can end all of an account's sessions without suspending it (step-up, reason, audit). A sign-in that sends a current refresh token of the same account and application ends that session. Both consoles and both apps let people change their password and end their own sessions; a session is labelled by application and platform only. |

### Session lifecycle

```mermaid
sequenceDiagram
  participant App
  participant API
  participant DB
  App->>API: POST /auth/login (phone, password)
  API->>DB: verify Argon2id hash, create session (refresh hash)
  API-->>App: access (10m) + refresh (opaque)
  App->>API: POST /auth/refresh (refresh)
  API->>DB: rotate: mark old used, store new hash (same family)
  Note over API,DB: old token reused → revoke entire family (theft detected)
  App->>API: POST /auth/logout
  API->>DB: revoke session, emit session.revoked (sockets disconnect)
```

## Part B: Authorization

### Application-scoped sessions (DC-002, session 15)

One identity, several roles, but every session belongs to one application, bound at sign-in (after `mayUseClient`) and kept by refresh, so a session can never widen. A session's permissions are the account's role permissions limited to its application (`permissionsForSession`):

| Session | Permissions it can carry |
|---|---|
| CUSTOMER_APP | `addresses.own`, `orders.own`, `support.own` |
| COURIER_APP | `courier.work`, `support.own` |
| MERCHANT_WEB | `merchant.portal` (every merchant call still checks membership, branch scope and capability), `support.own` |
| ADMIN_WEB | staff permissions only (never customer or courier self-service) |

Endpoints without a permission (for example `/me`, `/me/courier-application`) stay shared by all applications. `GET /me` returns the session's permissions. The client identifier sent at sign-in is not trusted on its own: the server checks the account may use that application before binding it. Future Socket.IO connections reuse the same principal. Sensitive changes also need a recent proof of identity ([ADR-0027](adr/0027-step-up-authentication.md)).

**Concurrent sessions (ASVS 7.1.2).** There is **no maximum**: an account may hold any number of sessions at once, one per sign-in, on any mix of devices, so there is no action for a maximum being reached. What limits them: each ends at its idle or absolute lifetime (D-002c); a sign-in that sends a current refresh token of the same account and application ends that session; people see their sessions and can end any of them (ending another one asks for a recent proof of identity); staff with `users.suspend` can end them all; and everyone can be signed out at once (`sessions:revoke-all`, [support procedures](runbooks/support-procedures.md)). Whether to set a maximum is open (D-096).

**Losing a role ends the application's sessions (T-SEC-004).** Revoking a role, in the same transaction, revokes the sessions of every application the account may no longer use (`mayUseClient`); the others stay. Sockets and push tokens of the ended sessions follow from `identity.sessions_revoked`. Refresh refuses a session whose account may not use its client, and sign-in re-checks the roles under a lock on the account, so a login running at the same time leaves nothing behind.

### Model

Roles combined with ownership and context checks (plan §5.2):

1. **Role:** coarse capability, for example `MERCHANT_MANAGER` or `FINANCE`.
2. **Permission:** a constant checked by guards, for example `orders.accept` or `refunds.create`. Roles map to permissions in a code-defined table that is seeded to the database.
3. **Ownership and context:** a policy function per resource. For example, `canActOnStore(principal, storeId)` checks `merchant_members` for that store's merchant. Resource lookups always filter by ownership in the query itself (`WHERE id = :id AND customer_id = :me`). Anything else returns `404`, which prevents IDOR and ID enumeration.

### Roles (proposed in D-017)

| Role | Scope | Notes |
|---|---|---|
| `CUSTOMER` | Own data | |
| `COURIER` | Own profile, own offers and deliveries | `PLATFORM` or `STORE` type (D-014) |
| `MERCHANT_OWNER` | One merchant, all its stores | Manages members and sees finance |
| `MERCHANT_MANAGER` | Assigned stores | Catalog, inventory, orders. No finance and no member management. |
| `MERCHANT_STAFF` | Assigned stores | Order handling only |
| `SUPPORT` | Platform | Read orders, add notes and tickets, limited cancels. No money or role changes (plan §5.1). |
| `OPS_ADMIN` | Platform | Merchants, couriers, dispatch, order overrides, cities and service areas (D-017c) |
| `FINANCE` | Platform | Refunds, cash reconciliation, settlements |
| `SUPER_ADMIN` | Platform | Role management. Use sparingly. MFA required. |

### Access-control matrix (key operations)

| Operation | C | K | M-Owner | M-Mgr | M-Staff | Support | Ops | Finance | Super |
|---|---|---|---|---|---|---|---|---|---|
| View own order | ✅ | – | – | – | – | – | – | – | – |
| View any order | – | – | own stores | own stores | own stores | ✅ | ✅ | ✅ | ✅ |
| Accept or reject an order | – | – | ✅ | ✅ | ✅ | – | ✅ override | – | ✅ |
| Edit catalog or price | – | – | ✅ | ✅ | – | – | – | – | – |
| Adjust inventory | – | – | ✅ | ✅ | ✅ (if permitted) | – | – | – | – |
| Accept an offer | – | eligible only | – | – | – | – | – | – | – |
| See customer contact | after placing | after assignment only | own orders, minimal | ✓ | ✓ | ✅ (audited) | ✅ (audited) | – | ✅ |
| Cancel after acceptance | – | – | – | – | – | ✅ reason | ✅ | – | ✅ |
| Refund | – | – | – | – | – | – | – | ✅ | ✅ |
| Confirm cash or settlement | – | – | view | – | – | – | – | ✅ | ✅ |
| Change roles | – | – | members only | – | – | – | – | – | ✅ |
| View audit log | – | – | – | – | – | – | read | read | ✅ |
| Manage cities and service areas (`geo.manage`) | – | – | – | – | – | – | ✅ | – | ✅ |
| Activate or deactivate a country or market (`markets.activate`, with a reason; session 28) | – | – | – | – | – | – | – | – | ✅ |
| Change platform branding and its files (`branding.manage`; session 28) | – | – | – | – | – | – | – | – | ✅ |
| Upload own verification documents (`courier.work`) / read couriers' documents (`couriers.manage`, audited) | – | ✅ own | – | – | – | – | ✅ | – | ✅ |
| Merchant verification documents (session 33): the merchant OWNER uploads and reads their own merchant's; `merchants.manage` uploads, reads (audited) and reviews any | – | – | ✅ own | – | – | – | ✅ | – | ✅ |

Every admin and support mutation, and every view of sensitive personal data by staff, writes `audit_logs` (plan §20.5).

### Security test obligations (T-SEC-001)

For every resource route, the suite proves that:

- one customer cannot read another customer's order;
- a merchant member cannot act on another merchant's store;
- an ineligible courier cannot accept an offer;
- a courier cannot see customer details before assignment;
- a suspended user's existing token is rejected within the cache TTL;
- an unauthorized room join is refused;
- the support role cannot refund or change roles.
