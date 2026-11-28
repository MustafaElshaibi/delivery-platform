# ADR-0020: Merchant invitations for existing accounts

- **Status:** Accepted (session 27, T-AUTH-019)
- **Decision source:** D-022 / T-AUTH-019 (approved in session 15):
  - one identity with several roles and memberships;
  - a standalone acceptance page that needs no existing membership;
  - acceptance requires authentication and verified ownership of the invited email;
  - accounts are never merged on an unverified email, and opening a link never grants anything;
  - the inviter's permission, the merchant status, the role and the scope are re-checked at acceptance;
  - the membership and the consumption of the invitation happen in one transaction.

## Context

An invitation sent to an email that already had an account (a customer, a courier, platform staff) could not be accepted:

- the new-account form answered `INVITATION_REQUIRES_SIGN_IN`;
- the signed-in route needs a merchant-web session, which the account cannot open without a membership (DC-002, `mayUseClient`).

Platform support had to step in. Also, no acceptance path re-checked the invitation: a suspended merchant, a closed branch or a removed inviter did not stop it.

## Decision

1. **Two public steps on the invitation page.** No session is issued at any point.
   - `POST /merchant-invitations/existing-account/code` `{token, password}`:
     - the invitation is checked first; an unknown, used, revoked or expired token is refused before any password work;
     - identity checks the password of the account that holds the invited email (`AuthService.checkPassword`, shared with login):
       - generic `INVALID_CREDENTIALS` for an unknown account, a locked account or a wrong password, with equalised timing;
       - a wrong password counts toward the same progressive lockout as login;
       - the failure counter is not cleared, because this is not a completed login;
       - a suspended account is refused;
     - identity then creates a verification challenge with the new purpose `ACCEPT_INVITATION`, sent by email to the invited address. The usual limits apply: 10 minutes, 5 tries, 60 s resend cooldown, 5 an hour.
   - `POST /merchant-invitations/existing-account/accept` `{token, challengeId, code}`:
     - the code is checked against the account holding the invited email, the purpose and the target; each try is counted and committed;
     - then one transaction:
       - consumes the invitation (exactly one winner);
       - re-checks it (point 3);
       - consumes the code and marks the email verified, because the code proved the mailbox;
       - grants the membership and the derived `MERCHANT` role;
       - writes the audit entry `merchant.invitation_accepted` with `method: EMAIL_CODE`.
   - The member then signs in to merchant web as usual. MFA still applies there if the account has it.
2. **Its own challenge purpose.** `ACCEPT_INVITATION` keeps these codes apart from the others: they cannot be confirmed through `/me/verifications/:id/confirm`, and an ordinary email-verification code cannot accept an invitation.
3. **Re-check at acceptance, on every path** (new account, signed in, existing account):
   - **Merchant:** `SUSPENDED` or `REJECTED` gives `403 MERCHANT_NOT_ACTIVE`. `PENDING_REVIEW` is allowed, because the first owner is invited before approval.
   - **Branch scope:** every listed branch must still belong to the merchant and must not be `CLOSED`, otherwise `INVITATION_NOT_VALID`.
   - **Inviter:** either an active member of the merchant with the `members.manage` capability (never for an `OWNER` invitation), or an active account with the platform permission `merchants.manage`. Otherwise `INVITATION_NOT_VALID`.
4. **The signed-in path now needs a verified email** (`422 EMAIL_NOT_VERIFIED`), as D-022 says. Members created through invitations have unverified emails. The portal then links to the invitation page, where the emailed code verifies the email and accepts in one go.
5. **Portal:**
   - the invitation page offers "I am new here" and "I already have an account";
   - the new-account form switches to the second mode when the email already has an account, keeping the code and the explanation.

## Consequences

- Anyone with an account can join a merchant without support, and the membership never depends on the link alone: the password and the mailbox are both proven.
- **Engineering choice (reversible):** an account with TOTP enrolled (platform staff) accepts with its password and the emailed code, not its TOTP. Acceptance creates a membership but no session, and every merchant-web sign-in still enforces MFA.
- **Production needs an email provider.** The only code sender today is the development provider (`OTP_PROVIDER=dev`). Production has no SMS or email provider yet (D-019; an email provider is not chosen). Until then this flow works in development and tests only, like the other verification codes.
- An invitation whose inviter lost their rights, or whose branch closed, must be issued again. This is deliberate.
- Not built: inviting by phone number, and showing the invitee which merchant and role the code is for before they authenticate.
