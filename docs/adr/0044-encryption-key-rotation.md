# ADR-0044: Encryption key rotation

- Status: accepted (ASVS V11.2.2, T-SEC-004)
- Runbook: [key-rotation](../runbooks/key-rotation.md)

## Decision

- New ciphertexts are `v2.<key id>.<iv>.<tag>.<ciphertext>` (AES-256-GCM). The additional data binds the format, the purpose and the key id. `v1` stays readable; no data migration.
- The key id is derived from the key (truncated HMAC-SHA256), so there is nothing to configure or to get wrong, and the existing variables stay as they are.
- One current key per purpose writes; optional `…_PREVIOUS_KEYS` only read.
- Re-encryption is a command, not a migration: batched, row-locked, compare-and-set, resumable, audited by counts. Each module declares its encrypted columns in its public contract.
- Payout destination details stay immutable. A trigger exception lets the ciphertext alone change, to another key id, inside a transaction that sets `dp.key_rotation`. The database cannot prove the plaintext is unchanged; this keeps accidental edits out, it is no defence against someone who holds both the database role and a key.

## Consequences

- Releases before this one cannot read `v2` values, so a rollback across it loses access to values written meanwhile until rolled forward.
- Rotation needs two deploys (read first, then write) before re-encrypting.
