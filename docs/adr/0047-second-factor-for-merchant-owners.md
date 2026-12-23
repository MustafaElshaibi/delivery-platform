# ADR-0047: Second factor for merchant owners, fresh proof and factor reset

- **Status:** Accepted (D-061a, D-061b, D-061c), T-AUTH-022
- **Date:** 2026-12-23

## Context

Only platform staff had a second factor ([ADR-0006](0006-identity-and-sessions.md)). Owners control a merchant's team, couriers and documents. An owner is not a platform role: it is a `merchant_members` row, and the same account may use the customer app.

## Decision

- **Where it is enforced.** `MembershipAccess` treats an `OWNER` membership as usable only when the account has a factor and the session verified it (`Principal.mfaVerified`). This covers every owner route, list, branch scope and realtime room, from any application. The merchant console additionally holds such a session at `ENROLLMENT_REQUIRED`.
- **No cycle.** `identity` asks "does this account own a merchant?" through `MerchantOwnershipRegistry`, which `merchants` fills at start. It fails closed when nothing registered.
- **No cache.** The session state is computed on each request, so becoming an owner takes effect on open sessions and losing ownership lifts the requirement (the factor stays).
- **Fresh proof** for enrolment, recovery codes, turning the factor off and phone or email changes: the step-up of [ADR-0027](0027-step-up-authentication.md). A password sign-in counts, unless the session still owes a code. A new factor clears the proofs of the account's other sessions.
- **Reset** by `users.mfa_reset` (super administrator), never of oneself, with a reason and the kind of identity check; one transaction removes the factor, ends the sessions, audits and queues the notices.
- **Setting:** `MERCHANT_OWNER_MFA_REQUIRED`, on by default, refused off in deployed environments.

## Consequences

- The customer app is not asked to enrol, but once an account has a factor, every sign-in of it asks for the code. Both mobile apps have that step (authenticator or recovery code, `POST /auth/mfa/verify`); they do not enrol. A pending session is kept in secure storage, flagged, so a restart returns to the code screen, and a running session that gets `403 MFA_REQUIRED` with `PENDING_VERIFICATION` goes there too.
- A first enrolment rests on the password alone. The mitigation is notice: adding or turning off a factor is told in the app and by email, or SMS without one.
- Couriers and customers still have no second factor.
- The load test signs in a manager instead of an owner.
- An invitation an owner sent before this rule stays valid (it cannot grant the owner role).
