# Session 62: least privilege and the remaining security findings that need no decision

2026-12-26, T-SEC-004. Defensive work on the platform's own code and deployment files.

## Done

| Requirement | Change |
|---|---|
| V13.2.2 | The application's storage login reads, writes and lists its two buckets only; its Redis login has no administration commands. The bucket command has its own login and Compose service (`storage-setup`). `deploy/check-data-services.sh` proves the rights and runs in both CI pipelines. Before the change the same script showed that the application could empty Redis and make private files public |
| V8.1.2 | [`field-access.md`](../field-access.md), with a check in `pnpm openapi:lint` for new personal or secret fields |
| V3.4.3 | `object-src 'none'` on the files domain; a PDF still opens in Chromium 159 |
| V14.2.1 (part) | Staff search text goes in the request body between the browser and the admin console |
| V15.2.1 | pnpm 12.4.2 → 12.30.1 for a critical advisory (GHSA-jg5c-8mvg-5wph, ADR-0002) |

Not met now: 1 high, 7 medium, 10 low.

## Left

- **Owner decisions:** D-061d (patching time frames), D-061e (malware scan, log service, secrets manager), D-061f (encryption between services).
- **Waits for the SMS provider:** the courier code on a new device (D-061a).
- **Needs a server:** V13.2.1, V13.2.5, V16.2.2, V16.4.2. **Needs an Android build:** V15.1.2.
- **Accepted by the owner:** V6.2.12, V6.5.5, V6.6.1 (D-117, D-118).
- An external review.

## Operator notes

An existing server needs new values in `env/data.env` and a new `env/storage-setup.env`; Redis and storage restart once. Steps: [deploy-vps.md](../runbooks/deploy-vps.md), "Storage buckets".

## Checks

| Check | Result |
|---|---|
| API integration, full, PostgreSQL 18, with Redis and storage logins limited as in `compose.data.yaml` | 1,891 passed, 2 skipped, no command refused by Redis. The test Redis also allowed `KEYS`, which only the tests' own clean-up uses; the bucket setup used the setup login |
| `deploy/check-data-services.sh` | 22 checks passed |
| API unit; API e2e | 918 passed, 3 skipped; 18 passed |
| admin-web unit; browser tests, full, production build | 159; 45 passed |
| Lint, format, type checks (API, admin-web), protected files | Passed |
| Compose files, Caddyfile | Valid |
| Docs coverage and its tests, OpenAPI lint | Passed (6 known warnings) |

Not run: the backup drill (`deploy/backup/drill.sh` was changed for the new login; syntax checked only), the image builds with the new pnpm, merchant-web and mobile suites (nothing of theirs changed), Safari and Firefox, and anything on a real server.
