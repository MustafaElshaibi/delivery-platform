-- T-DELIVERY-014 (D-007, D-009, D-017b): manual compensation proposals with a four-eyes decision.
CREATE TYPE "CompensationBeneficiary" AS ENUM ('COURIER', 'MERCHANT');
CREATE TYPE "CompensationStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED');

CREATE TABLE "compensation_proposals" (
    "id" UUID NOT NULL,
    "incident_id" UUID NOT NULL,
    "beneficiary" "CompensationBeneficiary" NOT NULL,
    "beneficiary_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "CompensationStatus" NOT NULL DEFAULT 'PROPOSED',
    "proposed_by" UUID NOT NULL,
    "proposed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,

    CONSTRAINT "compensation_proposals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "compensation_proposals_amount_check"
        CHECK ("amount_minor" > 0 AND "amount_minor" <= 1000000000000000),
    CONSTRAINT "compensation_proposals_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "compensation_proposals_reason_check"
        CHECK (length(btrim("reason")) BETWEEN 3 AND 500),
    CONSTRAINT "compensation_proposals_note_check"
        CHECK ("decision_note" IS NULL OR length("decision_note") <= 500),
    -- Four eyes: a decision names a person other than the proposer.
    CONSTRAINT "compensation_proposals_review_check" CHECK (
        ("status" = 'PROPOSED'
            AND "decided_by" IS NULL AND "decided_at" IS NULL AND "decision_note" IS NULL)
        OR ("status" <> 'PROPOSED'
            AND "decided_by" IS NOT NULL AND "decided_at" IS NOT NULL
            AND "decided_by" <> "proposed_by"))
);

ALTER TABLE "compensation_proposals" ADD CONSTRAINT "compensation_proposals_incident_id_fkey"
    FOREIGN KEY ("incident_id") REFERENCES "delivery_incidents"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "compensation_proposals_status_proposed_at_idx"
    ON "compensation_proposals"("status", "proposed_at");
CREATE INDEX "compensation_proposals_incident_id_idx" ON "compensation_proposals"("incident_id");
-- At most one pending or approved compensation per incident and beneficiary.
CREATE UNIQUE INDEX "compensation_proposals_live_key"
    ON "compensation_proposals"("incident_id", "beneficiary") WHERE "status" <> 'REJECTED';

-- What was proposed never changes; a decision is final.
CREATE FUNCTION "compensation_proposals_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'compensation proposals are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."status" <> 'PROPOSED' THEN
        RAISE EXCEPTION 'a decided compensation proposal is final' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW."id", NEW."incident_id", NEW."beneficiary", NEW."beneficiary_id", NEW."market_id",
        NEW."currency", NEW."amount_minor", NEW."reason", NEW."proposed_by", NEW."proposed_at")
       IS DISTINCT FROM
       (OLD."id", OLD."incident_id", OLD."beneficiary", OLD."beneficiary_id", OLD."market_id",
        OLD."currency", OLD."amount_minor", OLD."reason", OLD."proposed_by", OLD."proposed_at") THEN
        RAISE EXCEPTION 'what a compensation proposal recorded cannot change' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "compensation_proposals_guard" BEFORE UPDATE OR DELETE ON "compensation_proposals"
    FOR EACH ROW EXECUTE FUNCTION "compensation_proposals_guard"();
REVOKE DELETE, TRUNCATE ON "compensation_proposals" FROM app_runtime;
