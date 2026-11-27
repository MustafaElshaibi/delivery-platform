-- Courier cash reconciliation (T-SETTLEMENT-003; D-012, D-017b). Enum values: previous migration.

-- Discrepancies now name the courier and market whose cash they concern; a remittance shortage
-- has no payment. Older rows (collection differences) take them from their payment.
ALTER TABLE "cash_discrepancies"
    ADD COLUMN "courier_id" UUID,
    ADD COLUMN "currency" CHAR(3),
    ADD COLUMN "market_id" UUID,
    ADD COLUMN "proposal_reason" TEXT,
    ADD COLUMN "proposed_at" TIMESTAMPTZ(3),
    ADD COLUMN "proposed_by" UUID,
    ADD COLUMN "proposed_resolution" "DiscrepancyResolution",
    ADD COLUMN "recorded_by" UUID,
    ADD COLUMN "resolution" "DiscrepancyResolution",
    ADD COLUMN "resolved_by" UUID,
    ALTER COLUMN "payment_id" DROP NOT NULL;

UPDATE "cash_discrepancies" d
   SET "courier_id" = p."collected_by", "market_id" = p."market_id", "currency" = p."currency"
  FROM "payments" p
 WHERE p."id" = d."payment_id";

ALTER TABLE "cash_discrepancies"
    ALTER COLUMN "courier_id" SET NOT NULL,
    ALTER COLUMN "currency" SET NOT NULL,
    ALTER COLUMN "market_id" SET NOT NULL;

-- Exactly one source: a payment (collection differences) or none (remittance shortage).
ALTER TABLE "cash_discrepancies"
    ADD CONSTRAINT "cash_discrepancies_source_check" CHECK (
        ("kind" = 'COURIER_REMITTANCE_SHORTAGE') = ("payment_id" IS NULL)),
    ADD CONSTRAINT "cash_discrepancies_remittance_check" CHECK (
        "kind" <> 'COURIER_REMITTANCE_SHORTAGE'
        OR ("difference_minor" < 0 AND "recorded_by" IS NOT NULL
            AND "note" IS NOT NULL AND length(trim("note")) >= 3)),
    ADD CONSTRAINT "cash_discrepancies_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    -- Four eyes (D-017b): OPEN has no proposal; PROPOSED has one; RESOLVED was approved by
    -- someone other than the proposer, with the proposed resolution.
    ADD CONSTRAINT "cash_discrepancies_review_check" CHECK (
        ("status" = 'OPEN'
            AND "proposed_resolution" IS NULL AND "proposal_reason" IS NULL
            AND "proposed_by" IS NULL AND "proposed_at" IS NULL
            AND "resolution" IS NULL AND "resolved_by" IS NULL)
        OR ("status" = 'PROPOSED'
            AND "proposed_resolution" IS NOT NULL AND length(trim("proposal_reason")) >= 3
            AND "proposed_by" IS NOT NULL AND "proposed_at" IS NOT NULL
            AND "resolution" IS NULL AND "resolved_by" IS NULL)
        OR ("status" = 'RESOLVED'
            AND "proposed_resolution" IS NOT NULL AND length(trim("proposal_reason")) >= 3
            AND "proposed_by" IS NOT NULL AND "proposed_at" IS NOT NULL
            AND "resolution" = "proposed_resolution"
            AND "resolved_by" IS NOT NULL AND "resolved_by" <> "proposed_by")),
    ADD CONSTRAINT "cash_discrepancies_proposal_reason_check"
        CHECK ("proposal_reason" IS NULL OR length("proposal_reason") <= 500);

-- What happened is fixed; only the review moves (OPEN ⇄ PROPOSED → RESOLVED), and RESOLVED is
-- final. Rows created before reviews existed may still be RESOLVED without one (none in practice).
CREATE FUNCTION "cash_discrepancies_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'cash discrepancies are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."status" = 'RESOLVED' THEN
        RAISE EXCEPTION 'a resolved cash discrepancy is final' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."id" <> OLD."id" OR NEW."kind" <> OLD."kind"
       OR NEW."payment_id" IS DISTINCT FROM OLD."payment_id"
       OR NEW."courier_id" <> OLD."courier_id" OR NEW."market_id" <> OLD."market_id"
       OR NEW."currency" <> OLD."currency"
       OR NEW."expected_minor" <> OLD."expected_minor"
       OR NEW."collected_minor" <> OLD."collected_minor"
       OR NEW."difference_minor" <> OLD."difference_minor"
       OR NEW."note" IS DISTINCT FROM OLD."note"
       OR NEW."recorded_by" IS DISTINCT FROM OLD."recorded_by"
       OR NEW."created_at" <> OLD."created_at" THEN
        RAISE EXCEPTION 'what a cash discrepancy recorded cannot change' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "cash_discrepancies_guard" BEFORE UPDATE OR DELETE ON "cash_discrepancies"
    FOR EACH ROW EXECUTE FUNCTION "cash_discrepancies_guard"();

CREATE INDEX "cash_discrepancies_market_id_status_idx" ON "cash_discrepancies"("market_id", "status");
CREATE INDEX "cash_discrepancies_courier_id_market_id_idx" ON "cash_discrepancies"("courier_id", "market_id");

-- Daily reconciliation records: append-only snapshots (they flag; they never post).
CREATE TABLE "courier_cash_reconciliations" (
    "id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "business_date" DATE NOT NULL,
    "timezone" TEXT NOT NULL,
    "held_minor" BIGINT NOT NULL,
    "books_minor" BIGINT NOT NULL,
    "open_shortage_minor" BIGINT NOT NULL,
    "oldest_held_at" TIMESTAMPTZ(3),
    "due_after_hours" INTEGER NOT NULL,
    "overdue" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_cash_reconciliations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "courier_cash_reconciliations_amounts_check" CHECK (
        "open_shortage_minor" >= 0 AND "due_after_hours" BETWEEN 1 AND 168
        AND "currency" ~ '^[A-Z]{3}$')
);
CREATE INDEX "courier_cash_reconciliations_market_id_business_date_idx" ON "courier_cash_reconciliations"("market_id", "business_date");
CREATE UNIQUE INDEX "courier_cash_reconciliations_courier_id_market_id_business__key" ON "courier_cash_reconciliations"("courier_id", "market_id", "business_date");
CREATE TRIGGER "courier_cash_reconciliations_immutable" BEFORE UPDATE OR DELETE ON "courier_cash_reconciliations"
    FOR EACH ROW EXECUTE FUNCTION "courier_cash_handovers_immutable"();
REVOKE UPDATE, DELETE, TRUNCATE ON "courier_cash_reconciliations" FROM app_runtime;
