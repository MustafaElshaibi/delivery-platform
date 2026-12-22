-- T-OPS-006. One statement only: CONCURRENTLY cannot run inside a transaction.
CREATE INDEX CONCURRENTLY "notifications_retention_idx" ON "notifications" ("created_at") WHERE "erased_at" IS NULL;
