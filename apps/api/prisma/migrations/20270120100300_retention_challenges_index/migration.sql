-- T-OPS-006. One statement only: CONCURRENTLY cannot run inside a transaction.
CREATE INDEX CONCURRENTLY "verification_challenges_retention_idx" ON "verification_challenges" ("created_at") WHERE "target" <> '';
