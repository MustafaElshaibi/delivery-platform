-- T-DELIVERY-012: the reversal of one whole approved courier pay addition, proposed and approved
-- by two people. The addition itself is never edited. Record only: nothing is posted.

-- CreateTable
CREATE TABLE "courier_pay_addition_reversals" (
    "id" UUID NOT NULL,
    "addition_id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "CourierAdditionStatus" NOT NULL DEFAULT 'PROPOSED',
    "proposed_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,

    CONSTRAINT "courier_pay_addition_reversals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courier_pay_addition_reversals_addition_id_idx" ON "courier_pay_addition_reversals"("addition_id");

-- CreateIndex
CREATE INDEX "courier_pay_addition_reversals_status_created_at_idx" ON "courier_pay_addition_reversals"("status", "created_at");

-- AddForeignKey
ALTER TABLE "courier_pay_addition_reversals" ADD CONSTRAINT "courier_pay_addition_reversals_addition_id_fkey" FOREIGN KEY ("addition_id") REFERENCES "courier_pay_additions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written ─────────────────────────────────────────────────────────────

ALTER TABLE "courier_pay_addition_reversals"
    ADD CONSTRAINT "courier_pay_addition_reversals_reason_check"
        CHECK (length(btrim("reason")) BETWEEN 3 AND 500),
    ADD CONSTRAINT "courier_pay_addition_reversals_note_check"
        CHECK ("decision_note" IS NULL OR length("decision_note") <= 500),
    ADD CONSTRAINT "courier_pay_addition_reversals_decision_check" CHECK (
        ("status" = 'PROPOSED'
            AND "decided_by" IS NULL AND "decided_at" IS NULL AND "decision_note" IS NULL)
        OR ("status" <> 'PROPOSED' AND "decided_by" IS NOT NULL AND "decided_at" IS NOT NULL
            AND "decided_by" <> "proposed_by"));

-- At most one reversal of an addition (a rejected proposal is not one).
CREATE UNIQUE INDEX "courier_pay_addition_reversals_one_key"
    ON "courier_pay_addition_reversals"("addition_id") WHERE "status" <> 'REJECTED';

-- A reversal is of an approved addition, for exactly its amount; it starts as a proposal, what it
-- records never changes, a decision is final and nothing is deleted.
CREATE FUNCTION "courier_pay_addition_reversals_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'courier pay reversals are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PROPOSED' OR NOT EXISTS (
            SELECT 1 FROM "courier_pay_additions" a
             WHERE a."id" = NEW."addition_id" AND a."status" = 'APPROVED'
               AND a."courier_id" = NEW."courier_id" AND a."market_id" = NEW."market_id"
               AND a."currency" = NEW."currency" AND a."amount_minor" = NEW."amount_minor") THEN
            RAISE EXCEPTION 'a reversal proposes the whole of one approved addition' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."status" <> 'PROPOSED' THEN
        RAISE EXCEPTION 'a decided courier pay reversal is final' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note']) THEN
        RAISE EXCEPTION 'what a courier pay reversal recorded cannot change' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "courier_pay_addition_reversals_guard" BEFORE INSERT OR UPDATE OR DELETE
    ON "courier_pay_addition_reversals"
    FOR EACH ROW EXECUTE FUNCTION "courier_pay_addition_reversals_guard"();
REVOKE DELETE, TRUNCATE ON "courier_pay_addition_reversals" FROM app_runtime;
