# Runbook: rotate the encryption keys

Design: [ADR-0044](../adr/0044-encryption-key-rotation.md). Signing keys (JWT) rotate separately ([identity-and-access](../identity-and-access.md)).

> Tested against a development database only. No production rotation has been run.

## What the keys protect

| Variable (current) | Previous keys, read only | Stored in |
|---|---|---|
| `MFA_ENCRYPTION_KEY` | `MFA_ENCRYPTION_PREVIOUS_KEYS` | `users.mfa_secret_enc` |
| `COMMUNICATION_CREDENTIALS_KEY` | `COMMUNICATION_CREDENTIALS_PREVIOUS_KEYS` | `message_providers.encrypted_credentials`, `payment_provider_configs.encrypted_credentials`, `payout_provider_accounts.encrypted_webhook_secret` and `encrypted_previous_webhook_secret` |
| `PAYOUT_DETAILS_KEY` | `PAYOUT_DETAILS_PREVIOUS_KEYS` | `payout_destinations.encrypted_details` |
| `OTP_HMAC_SECRET` | `OUTBOX_SEAL_PREVIOUS_SECRETS` | values sealed inside pending outbox events and jobs (see the last section) |

Each "previous" variable is a comma-separated list. The server refuses to start when a key is not 32 bytes, is listed twice for one purpose, or when two purposes encrypt with the same key.

Stored values carry a key id (`v2.<key id>.…`). Values written before key ids existed (`v1.…`) stay readable.

## Rotate

Every API and worker instance must be able to read a key before any instance writes with it.

1. Generate a key: `openssl rand -base64 32`. Put it in the secret store.
2. **Teach every instance to read it.** Add the new key to the purpose's `…_PREVIOUS_…` variable in `deploy/env/api.env`, then `docker compose … up -d`.
3. **Write with it.** Make the new key the current one and move the old key to the previous list. `up -d` again.
4. **Re-encrypt** (safe while the API and worker run):

   ```sh
   docker compose -f compose.yaml [-f compose.data.yaml] run --rm api node dist/cli/rotate-encryption-keys.js          # dry run: counts
   docker compose -f compose.yaml [-f compose.data.yaml] run --rm api node dist/cli/rotate-encryption-keys.js --apply
   ```

   Locally: `pnpm --filter @dp/api build`, then `pnpm --filter @dp/api keys:rotate -- --apply`.

   Rows are locked in batches of 100 (`--batch-size`), and a value is replaced only while it is unchanged. An interrupted run is run again; finished values are skipped. Each batch writes an audit entry with counts and the key id, never a value.
5. **Verify:** `… rotate-encryption-keys.js --check` must print `check: clean` (exit code 0): no value needs a previous key and none is unreadable.
6. **Remove the old key** from the previous list and `up -d`. Run `--check` once more. Keep the old key in the secret store for as long as any backup taken before step 4 is kept.

## When a run says NOT CLEAN

- **Unreadable** values are under a key that is not configured, or are damaged. The command lists up to 20 row ids per table and leaves them untouched. Add the missing key to the previous list and run again. If the key is lost, the value is lost: the person enrols MFA again, the provider credentials are entered again, or a new payout destination is proposed.

Entering provider credentials again on the admin pages replaces the unreadable value. Enter **every field**: a messaging provider refuses anything else (`INVALID_CREDENTIALS`), and Stripe refuses a set without the webhook signing secret (`STORED_CREDENTIALS_UNREADABLE`).

A running server that cannot read provider credentials refuses as if there were none, logs `A stored secret could not be read` (purpose, code, provider or row id) and counts `security.secret_unreadable`.
- **Previous key** or **old format** after `--apply`: something wrote during the run, usually an instance that still has the old current key. Finish step 3, then run `--apply` again.

## After a key may have leaked

Re-encrypting does not protect a copy that was already taken: a stolen dump or backup stays readable with the leaked key.

1. Rotate at once (all steps above), and remove the leaked key. Do not leave it in a previous list longer than the run needs.
2. Treat the protected values as disclosed if the attacker could also have read the database or a backup:
   - **MFA:** the TOTP secrets are compromised. There is no administrator MFA reset tool yet; the technical contact decides how affected staff are re-enrolled.
   - **Provider credentials:** revoke and reissue them at each provider, then enter the new ones.
   - **Payout details:** an exposure of personal and bank data. Handle it as a data incident (legal duties are an owner decision).
3. Record the incident. Keep the leaked key only where it is needed to restore a backup, and treat that backup as sensitive.

## Restoring a backup taken before a rotation

The restored rows are under the old key. Before starting the API, add that key to the previous list, then run `--apply` and `--check` again. Without it those values are unreadable (the API refuses them with `SECRET_KEY_UNKNOWN` or `SECRET_UNREADABLE`; it never returns anything in their place). Follow [backup-and-restore](backup-and-restore.md) for the rest.

## Upgrading to, and rolling back from, key ids

- The first release with key ids writes `v2` values. **Releases before it cannot read them.** After a rollback, MFA secrets, credentials and payout details written by the newer release are unreadable to the old one until you roll forward again.
- A deployment that used one key for two purposes no longer starts. Give one purpose a new key and list the shared key as its previous key, then re-encrypt.

## `OTP_HMAC_SECRET`

Changing it also ends what is keyed by it and cannot be re-encrypted: open verification codes, delivery PINs and **MFA recovery codes** stop verifying. `OUTBOX_SEAL_PREVIOUS_SECRETS` only lets pending invitation and account emails still be opened. `--check` does **not** cover them: keep the old secret listed until the queues hold no such job (invitations live at most 7 days; look at the failed jobs too, [outbox-and-queues](outbox-and-queues.md)).
