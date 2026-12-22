# ADR-0027: Step-up authentication for sensitive actions

**Status:** Accepted (engineering choice, reversible) · 2026-12-05 · T-AUTH-018, T-AUTH-020, D-002c

## Decision

- `user_sessions.recent_auth_at` records the last proof of identity: a password login for accounts without MFA, an MFA code, or `POST /auth/step-up`. Refresh never sets it.
- Recent means within `STEP_UP_MAX_AGE_MINUTES` (default 15, 1–720; no approved number exists).
- Accounts with MFA confirm with a new TOTP or recovery code (a used time step is refused); others with their password. Failures count like failed MFA codes.
- Refusal: 403 `RECENT_AUTH_REQUIRED` with `details[{field:"method", issue:"totp"|"password"}]`, checked after the permission.
- Gated: create staff; grant and revoke roles; record cash, close, propose and approve shortages; create and retire pricing and courier pay rules; change, schedule or cancel finance policy changes; add or change messaging providers and their routes (credentials, ADR-0026); merchant owners' invitations and member removal.
- Both consoles open one confirmation dialog; the person then repeats the action.

## Consequences

- Sessions that existed before the migration confirm once before their first sensitive action.
- Refunds, payouts and manual ledger corrections must use the same check when built.
- Map provider settings and administrator-side merchant invitations are not gated (superseded for invitations by the addendum).

## Addendum 2026-12-22 (T-AUTH-018 closing sweep)

- Refunds, payouts, payout destinations, collections and ledger corrections use the check.
- Added under D-002c: platform staff inviting a merchant member (an owner included) or removing one, and changes to the `payments.webhooks` policy (`payments.providers.manage`, like the other provider configuration).
- Every mutating authenticated route now declares whether it needs step-up in `apps/api/test/helpers/authz-matrix.ts`, with a reason when it does not. Reasons starting `Open:` are decisions D-002c does not clearly cover; they are listed in [authorization](../authorization.md#step-up-decisions-left-open). Map provider settings stay ungated.
