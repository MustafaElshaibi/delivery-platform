-- T-SETTLEMENT-002 R8 (ADR-0038, settlement-lifecycle §3.1 adjustment templates, §6.1): authorised
-- ledger adjustments. A template posting or a manual reversal is proposed by one person and
-- approved by another; the approval posts once through the ledger. Additive: no applied migration
-- is edited and no existing table changes.

-- Evidence for an adjustment is its own purpose (private; read only through the ledger module).
ALTER TYPE "FilePurpose" ADD VALUE 'LEDGER_ADJUSTMENT_EVIDENCE';

-- CreateTable
CREATE TABLE "ledger_adjustments" (
    "id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "template" TEXT,
    "rule_version" INTEGER,
    "party_type" TEXT,
    "party_id" UUID,
    "amount_minor" BIGINT NOT NULL,
    "reverses_transaction_id" UUID,
    "reason" TEXT NOT NULL,
    "evidence_file_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "proposed_by" UUID NOT NULL,
    "approved_by" UUID,
    "rejected_by" UUID,
    "reject_reason" TEXT,
    "decided_at" TIMESTAMPTZ(3),
    "approval_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "ledger_transaction_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_txid" BIGINT NOT NULL DEFAULT txid_current(),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ledger_adjustments_ledger_transaction_id_key" ON "ledger_adjustments"("ledger_transaction_id");
CREATE INDEX "ledger_adjustments_market_id_status_idx" ON "ledger_adjustments"("market_id", "status");
CREATE INDEX "ledger_adjustments_status_expires_at_idx" ON "ledger_adjustments"("status", "expires_at");
CREATE INDEX "ledger_adjustments_party_id_party_type_idx" ON "ledger_adjustments"("party_id", "party_type");

-- AddForeignKey
ALTER TABLE "ledger_adjustments" ADD CONSTRAINT "ledger_adjustments_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ledger_adjustments" ADD CONSTRAINT "ledger_adjustments_reverses_transaction_id_fkey" FOREIGN KEY ("reverses_transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ledger_adjustments" ADD CONSTRAINT "ledger_adjustments_ledger_transaction_id_fkey" FOREIGN KEY ("ledger_transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Values ──────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "ledger_adjustments"
    ADD CONSTRAINT "ledger_adjustments_values_check" CHECK (
        "currency" ~ '^[A-Z]{3}$'
        AND "amount_minor" > 0 AND "amount_minor" <= 1000000000000000
        AND "status" IN ('PROPOSED', 'APPROVED', 'REJECTED', 'EXPIRED')
        AND "approval_hash" ~ '^[0-9a-f]{64}$'
        AND length(btrim("reason")) BETWEEN 3 AND 500
        AND ("reject_reason" IS NULL OR length(btrim("reject_reason")) BETWEEN 3 AND 500)
        AND "expires_at" > "created_at"
        AND "version" >= 1),
    -- Exactly one of a template or a reversal. A template names its rule version and its party;
    -- a reversal has neither (the original posting says whose books it touches).
    ADD CONSTRAINT "ledger_adjustments_shape_check" CHECK (
        ("template" IS NULL) <> ("reverses_transaction_id" IS NULL)
        AND (("template" IS NULL) = ("rule_version" IS NULL))
        AND ("template" IS NULL OR "rule_version" >= 1)
        AND (("template" IS NULL) = ("party_type" IS NULL))
        AND (("party_type" IS NULL) = ("party_id" IS NULL))
        AND ("party_type" IS NULL OR "party_type" IN ('MERCHANT', 'COURIER'))
        AND ("template" IS NULL OR "template" IN (
            'COMMISSION_UNDERCHARGED', 'COMMISSION_OVERCHARGED', 'MERCHANT_GOODWILL_CREDIT',
            'COURIER_GOODWILL_CREDIT', 'COURIER_PAY_REDUCTION', 'COURIER_RECEIVABLE_RECOVERY',
            'MERCHANT_RECEIVABLE_WRITE_OFF'))),
    -- Four eyes by user id (D-017b); no role bypasses a CHECK. A rejection is a decision too.
    ADD CONSTRAINT "ledger_adjustments_four_eyes_check" CHECK (
        ("approved_by" IS NULL OR "approved_by" <> "proposed_by")
        AND ("rejected_by" IS NULL OR "rejected_by" <> "proposed_by")),
    ADD CONSTRAINT "ledger_adjustments_state_check" CHECK (
        (("status" = 'APPROVED') = ("approved_by" IS NOT NULL))
        AND (("status" = 'APPROVED') = ("ledger_transaction_id" IS NOT NULL))
        AND (("status" = 'REJECTED') = ("rejected_by" IS NOT NULL))
        AND (("status" = 'REJECTED') = ("reject_reason" IS NOT NULL))
        AND (("status" = 'PROPOSED') = ("decided_at" IS NULL))
        AND ("status" <> 'PROPOSED' OR "ledger_transaction_id" IS NULL));

-- A transaction has at most one live reversal proposal (or approved adjustment).
CREATE UNIQUE INDEX "ledger_adjustments_one_live_reversal"
    ON "ledger_adjustments" ("reverses_transaction_id")
    WHERE "reverses_transaction_id" IS NOT NULL AND "status" IN ('PROPOSED', 'APPROVED');

-- ── Guards. Triggers fire for every role, the table owner included. ─────────────────────────────
CREATE FUNCTION "ledger_adjustments_no_truncate"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ledger adjustments are never truncated' USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "ledger_adjustments_no_truncate" BEFORE TRUNCATE ON "ledger_adjustments"
    FOR EACH STATEMENT EXECUTE FUNCTION "ledger_adjustments_no_truncate"();

CREATE FUNCTION "ledger_adjustments_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    allowed text[];
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'ledger adjustments are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PROPOSED' OR NEW."version" <> 1 OR NEW."created_txid" <> txid_current()
           OR NEW."approved_by" IS NOT NULL OR NEW."rejected_by" IS NOT NULL
           OR NEW."ledger_transaction_id" IS NOT NULL THEN
            RAISE EXCEPTION 'an adjustment starts as a plain PROPOSED proposal'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."evidence_file_id" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "stored_files" f
             WHERE f."id" = NEW."evidence_file_id"
               AND f."purpose"::text = 'LEDGER_ADJUSTMENT_EVIDENCE') THEN
            RAISE EXCEPTION 'adjustment evidence must be a ledger adjustment evidence file'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "markets" m
                        WHERE m."id" = NEW."market_id" AND m."currency_code" = NEW."currency") THEN
            RAISE EXCEPTION 'adjustment currency must be its market''s currency'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    -- Forward only: a decided adjustment never changes again.
    IF OLD."status" <> 'PROPOSED' THEN
        RAISE EXCEPTION 'a decided adjustment is final' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'APPROVED' THEN
        -- The posting is this adjustment's own: its template posting, or the reversal it names.
        IF NOT EXISTS (
            SELECT 1 FROM "ledger_transactions" t
             WHERE t."id" = NEW."ledger_transaction_id"
               AND ((OLD."template" IS NOT NULL AND t."source_type" = 'ledger_adjustment'
                     AND t."source_id" = OLD."id"::text)
                 OR (OLD."reverses_transaction_id" IS NOT NULL
                     AND t."reverses_id" = OLD."reverses_transaction_id"))) THEN
            RAISE EXCEPTION 'an approval names the posting of this adjustment'
                USING ERRCODE = 'check_violation';
        END IF;
        allowed := ARRAY['approved_by', 'decided_at', 'ledger_transaction_id'];
    ELSIF NEW."status" = 'REJECTED' THEN
        allowed := ARRAY['rejected_by', 'reject_reason', 'decided_at'];
    ELSIF NEW."status" = 'EXPIRED' THEN
        IF OLD."expires_at" > now() THEN
            RAISE EXCEPTION 'a proposal expires only after its expiry time'
                USING ERRCODE = 'check_violation';
        END IF;
        allowed := ARRAY['decided_at'];
    ELSE
        RAISE EXCEPTION 'adjustment transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    allowed := allowed || ARRAY['status', 'version'];
    IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
        RAISE EXCEPTION 'adjustment terms are immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "ledger_adjustments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "ledger_adjustments"
    FOR EACH ROW EXECUTE FUNCTION "ledger_adjustments_guard"();
