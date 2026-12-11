-- T-SETTLEMENT-002 R1 (ADR-0038): the posting rule and version that produced a ledger transaction.
-- Nullable: historical rows stay NULL (replayed with version 1). Written at insert only; the
-- immutability triggers are unchanged. Never part of `kind` (the idempotency key does not change).
ALTER TABLE "ledger_transactions" ADD COLUMN "rule_key" TEXT,
ADD COLUMN "rule_version" INTEGER;

ALTER TABLE "ledger_transactions"
  ADD CONSTRAINT "ledger_transactions_rule_chk"
  CHECK (("rule_key" IS NULL) = ("rule_version" IS NULL) AND ("rule_version" IS NULL OR "rule_version" > 0));
