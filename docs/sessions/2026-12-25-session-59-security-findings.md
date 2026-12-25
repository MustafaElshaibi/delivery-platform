# Session 59 (security findings): the Low requirements of the ASVS self-review

2026-12-25, T-SEC-004. Branch `claude/t-sec-004-low-findings`. Defensive work on the platform's own code.

## Done

21 of the 36 requirements marked "Not met (Low)" are met; each row of [`security-review.md`](../security-review.md) names its evidence.

- **Limits** (V2.4.1): per account, writes a minute; orders, support tickets and messages, uploads an hour (`ACCOUNT_*`). Migration `20270214100000_account_quota_indexes` (two indexes). Messages in Arabic and English in the clients that can meet them.
- **SMTP** (V1.3.6, V13.2.4): only hosts and ports the operator lists.
- **Logging** (V16.2.1, V16.3.1 to V16.3.3): signed-in user on lines; refused input, rules, limits and sockets, and token authentications.
- **Sessions** (V7.4.5, V7.5.2, V14.3.2): `sessions:revoke-all`; ending another session asks for a fresh proof (consoles and apps); signed downloads are `no-store`.
- **Also:** recovery codes under Argon2id (V6.5.2); no HTTP redirect on the API domain (V4.1.2); consoles and the customer app drop what they held at sign-out (part of V14.3.1).
- **Documents:** [`logging.md`](../logging.md), [`cryptography.md`](../cryptography.md), [`data-protection.md`](../data-protection.md), and sections in [`security.md`](../security.md) and [`identity-and-access.md`](../identity-and-access.md) (V5.1.1, V7.1.2, V11.1.1, V11.1.2, V14.1.1, V14.1.2, V15.1.3, V16.1.1, V16.2.3).

## Left

| Requirements | Why |
|---|---|
| V6.2.12, V6.5.5, V6.6.1, V11.5.1 | Owner: sign-in design or a new data set (D-117, D-118) |
| V13.2.1, V13.2.5, V16.2.2, V16.4.2 | Need a server |
| V14.3.1 (courier part) | Owner: D-095 |
| V14.2.4 | Follows retention and encryption decisions |
| V15.1.2 | A complete inventory includes Android libraries, which needs an Android build environment |
| V3.4.3, V8.1.2, V13.2.2, V14.2.1 | Not done: a browser check of PDFs under a stricter policy; a field-by-field rules document; storage and Redis identities with a deployment test; search terms out of URLs (the search routes were being changed by another session) |

Open decisions recorded: D-095 to D-099, D-117, D-118.

## Operator notes

- Set `SMTP_ALLOWED_HOSTS` before SMTP settings are saved on the admin pages in staging or production; with an empty list they are refused.
- Plain HTTP to the API domain now answers 403.

## Checks

| Check | Result |
|---|---|
| Lint, format, rules:check, typecheck (API, both consoles, TS client) | Passed |
| API unit | 890 passed, 3 skipped |
| API e2e | 18 passed |
| Schema drift; OpenAPI export and lint | No drift, no diff; valid (6 warnings) |
| admin-web, merchant-web unit; design system | 149, 74, 7 passed |
| Mobile format and analyze; tests (core, customer, courier) | Clean; 78, 327, 165 passed |
| Proxy check (`deploy/maps/check-serving.sh`) | Passed |
| API integration, full, with object storage | 1808 passed, 2 skipped (both need a real Firebase project) |
| Browser tests on the production builds: admin-web, merchant-web | 42, 16 passed |
| Build (API, both consoles, TS client, design-system preview) | Passed, each run directly (nested `pnpm` fails in this container) |

Not run: the device integration tests of the apps (`mobile:integration`), `monitoring:check`, `load:check`, CI itself, and anything on a server.
