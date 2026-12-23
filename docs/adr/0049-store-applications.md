# ADR-0049: Store applications ("Add your store")

- **Status:** Accepted (D-070, D-022), T-MERCHANT-009
- **Date:** 2026-12-23

## Context

Only staff could create a merchant. D-070 approves store applications; D-022 keeps documents and staff approval before anything opens.

## Decision

- **No second model.** One transaction creates an ordinary merchant (`PENDING_REVIEW`), its first branch (`PAUSED`, no coverage, platform delivery, 20 minutes preparation), the applicant's `OWNER` membership, the derived `MERCHANT` role and a `merchant_applications` row. Documents, members, catalog and the second factor work as for any merchant.
- **One state machine.** Staff decide with `POST /admin/merchants/:merchantId/status`. The same transaction records the decision on the application, refuses a decision on one's own application and appends `merchant.application_decided` (no reason in the event). The application's state is `outcome` (none = waiting). Nobody reviews or withdraws documents of a merchant they are a member of (`MERCHANT_DOCUMENT_SELF_REVIEW`).
- **Nothing outward before approval.** `merchantAllows` refuses `members.manage` and `couriers.manage` writes while `PENDING_REVIEW`; opening a branch is refused for owner and staff; product pictures, store logos and covers (public) are refused through `FileUploadRules` for an account whose memberships are all unapproved. Staff may still invite a member on the merchant's behalf.
- **Limits.** A partial unique index allows one undecided application per account; at most 3 applications in 30 days (`APPLICATION_LIMIT`, `APPLICATION_WINDOW_DAYS`). Verified phone, `Idempotency-Key`, rate limit.
- **Kinds.** Only store types that are active, enabled in the market and not `regulated`.
- **Suspended account.** The worker closes the undecided application (`CLOSED`, merchant `REJECTED`) on `identity.user_suspended`; approval is refused even before it runs. There is no account deletion.
- **Sign-in.** The merchant console signs in with email and password (D-002). The customer app's state screen asks an applicant without an email to add and confirm one (the existing email change), and does not change how anyone signs in.

## Consequences

- An approved application still needs coverage (set by staff) and accepted documents before the branch opens.
- A rejected merchant row stays; its applicant sees the reason and may apply again within the limit.
- Applying on the web, without the app, is not offered (follow-up).
- The admin console shows the map position as coordinates; it has no map view.
- Which mobile number can sign in to the merchant console is an open question (`docs/open-decisions.md`).
