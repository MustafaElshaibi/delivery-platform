# Cryptography: key management and inventory

The policy for cryptographic keys (ASVS 11.1.1) and the list of keys, algorithms and certificates (ASVS 11.1.2). Update this file in the same change that adds or alters any of them. The owner approved the periods below on 2026-12-25 (D-097 in [`open-decisions.md`](open-decisions.md)).

## Key management policy

The lifecycle follows NIST SP 800-57 Part 1.

1. **Generation.** Keys and secrets come from a cryptographic random generator: `pnpm --filter @dp/api secrets:generate` or `openssl rand -base64 32`. At least 128 bits of security; symmetric keys are 256 bits. No key is derived from a password.
2. **Distribution and storage.** Each environment has its own keys. They live in the root-only environment files on the server (`deploy/env/`, never in git or images) and, for recovery, in the owner's secret store outside the server. No secrets manager is in use yet (D-061e). Passphrases that protect backups are never kept only on the server they protect.
3. **Sharing.** A key has one purpose and is held by as few parties as can use it: the service that uses it, and the owner for recovery. A key shared with a provider (a webhook secret) is shared with that provider only. The server refuses to start when one encryption key serves two purposes.
4. **Use.** Only as listed below. A key is never used to protect another kind of data.
5. **Rotation.** At once after suspected exposure, or when a person who could read it leaves. Otherwise at these intervals: signing and encryption keys yearly; provider credentials and webhook secrets yearly or as the provider requires; database, Redis and storage passwords yearly. Procedures: [key rotation runbook](runbooks/key-rotation.md) (encryption keys), [identity and access](identity-and-access.md) (signing keys).
6. **Retirement and destruction.** An old encryption key stays readable only until the re-encryption check is clean, then leaves the server. The owner's copy is kept as long as any backup made under it, then destroyed.
7. **Compromise.** Follow "After a key may have leaked" in the runbook and record the incident.

## Keys and secrets

| Key | Algorithm and use | Protects | Must not be used for | Rotation |
|---|---|---|---|---|
| `JWT_PRIVATE_KEY` (+ public keys) | Ed25519 signatures on access tokens (`jose`) | Integrity of access tokens. The claims are readable by anyone who holds the token | Encrypting anything | Key id; previous public keys still verify |
| `OTP_HMAC_SECRET` | HMAC-SHA256 | Verification codes, delivery PINs, the keyed step of recovery codes; derives the outbox seal key | Passwords | Ends open codes and recovery codes (runbook) |
| Outbox seal (derived) | AES-256-GCM | One-time links and codes inside pending outbox events and jobs | Anything stored for good | With `OTP_HMAC_SECRET`; `OUTBOX_SEAL_PREVIOUS_SECRETS` opens old ones |
| `MFA_ENCRYPTION_KEY` | AES-256-GCM | TOTP secrets | Other data | Runbook; previous keys read only |
| `COMMUNICATION_CREDENTIALS_KEY` | AES-256-GCM | Provider credentials (messaging, Stripe), stored payout webhook secrets | Other data | Runbook |
| `PAYOUT_DETAILS_KEY` | AES-256-GCM | Payout bank details | Other data | Runbook |
| `SESSION_SECRET` (each console) | AES-256-GCM | The session cookie of that console (tokens inside) | The other console or the API | Changing it signs that console's users out |
| `PAYOUT_WEBHOOK_SECRET` | HMAC-SHA256 | Origin of payout provider webhooks (the fake sandbox only today) | — | With the provider; stored secrets rotate with a bounded overlap ([settlement](settlement-lifecycle.md#provider-accounts-t-settlement-007)) |
| Stripe secret key and webhook signing secret | Provider's API key; HMAC-SHA256 | Calls to Stripe; origin of its webhooks | — | At Stripe |
| Messaging provider credentials | HMAC-SHA1/256 (Twilio, per its setting), HMAC or MD5 hash as the account is set (Vonage), HMAC-SHA256 (WhatsApp, httpSMS) | Calls to the provider; origin of delivery receipts | — | At the provider |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | RSA key in Google's service account | Push messages | — | At Firebase |
| Storage access and secret keys | AWS Signature V4 (HMAC-SHA256) | API access to object storage; presigned URLs | — | Change in `data.env` and `api.env` |
| Database and Redis passwords | SCRAM-SHA-256 (PostgreSQL); Redis `AUTH` | Access to the servers | — | Change on the server and in the environment files |
| `PGBACKREST_REPO1_CIPHER_PASS` | AES-256-CBC (pgBackRest) | Database backups | Anything else | A new repository; keep the old passphrase while its backups are kept |
| `BACKUP_FILES_PASSPHRASE` | rclone `crypt` (XSalsa20-Poly1305) | File backups and their names | Anything else | A new backup set; same rule |

## Hashes of stored secrets

| Value | Stored as |
|---|---|
| Passwords; MFA recovery codes (over their HMAC) | Argon2id, m=19 MiB, t=2, p=1, a random salt each |
| Refresh tokens, invitation tokens, socket tickets | SHA-256 (256-bit random values) |
| One-time codes and delivery PINs | HMAC-SHA256 with `OTP_HMAC_SECRET`, bound to their record |

SHA-256 also identifies content (files, webhook bodies, idempotent requests). HMAC-SHA1 is used by TOTP, as authenticator apps require.

## Certificates and transport

| Certificate | Issued by | Renewed by |
|---|---|---|
| The four public domains | Let's Encrypt through Caddy (`TLS` = an email), or Caddy's own authority for trials | Caddy, automatically; keys stay in the `caddy-data` volume |
| Outbound HTTPS and SMTP with TLS | Public authorities in the Node trust store | — |
| Android application signing | Not set up: release builds use the debug key (owner, T-BRAND-003) | — |

Traffic inside the deployment (proxy to applications, database, Redis, storage) is not encrypted (D-061f). Data at rest is encrypted only where this file says so.
