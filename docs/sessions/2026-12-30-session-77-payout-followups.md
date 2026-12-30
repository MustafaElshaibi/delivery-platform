# Session 77 (2026-12-30): payout follow-ups (T-SETTLEMENT-007)

**Done:**

- **After a bank return (D-052, still open).** Behind the policy `settlement.destination_after_return` (default off). When on, approving a return marks the destination `REVERIFICATION_REQUIRED` in the same transaction, and also other verified destinations of the party that name the same account. Prepare, approve, execute and mark-sent answer `PAYOUT_DESTINATION_REVERIFICATION_REQUIRED` until Finance verifies it again. The admin console shows the state and reason in both languages.
- **Payout provider accounts.** `payout_provider_accounts` with an encrypted, write-only webhook secret, a bounded overlap on rotation, and `GET`/`PUT`/`DELETE` routes under `/admin/settlements/payout-providers`. `PAYOUT_WEBHOOK_SECRET` still works while nothing is stored.
- Migration `20270223100000_payout_followups`. Docs: settlement-lifecycle, api-contracts, authorization, ERD, key rotation, cryptography.

**Limits:** a sent transfer or a made provider call cannot be stopped; turning the policy off does not clear marks; no screen for provider accounts; no real provider and no accounting change (D-050).

**Checks:** reported to the coordinating session with their counts.
