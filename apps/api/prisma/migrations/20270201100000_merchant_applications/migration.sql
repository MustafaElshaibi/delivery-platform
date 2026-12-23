-- T-MERCHANT-009 (D-070, D-022, ADR-0049): "Add your store". One row per application: what the
-- person sent and, once, what was decided. The merchant, branch and owner membership it created
-- are ordinary rows; the merchant's status stays the only state machine.
CREATE TYPE "MerchantApplicationOutcome" AS ENUM ('APPROVED', 'REJECTED', 'CLOSED');

CREATE TABLE "merchant_applications" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "applicant_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "city_id" UUID NOT NULL,
    "store_type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_ar" TEXT,
    "address_text" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "phone" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" "MerchantApplicationOutcome",
    "decided_by_id" UUID,
    "decision_reason" TEXT,
    "decided_at" TIMESTAMPTZ(3),

    CONSTRAINT "merchant_applications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "merchant_applications_merchant_id_key" ON "merchant_applications"("merchant_id");
CREATE UNIQUE INDEX "merchant_applications_store_id_key" ON "merchant_applications"("store_id");
CREATE INDEX "merchant_applications_applicant_id_created_at_idx"
    ON "merchant_applications"("applicant_id", "created_at");
CREATE INDEX "merchant_applications_created_at_id_idx" ON "merchant_applications"("created_at", "id");

ALTER TABLE "merchant_applications"
    ADD CONSTRAINT "merchant_applications_merchant_id_fkey" FOREIGN KEY ("merchant_id")
        REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "merchant_applications_store_id_fkey" FOREIGN KEY ("store_id")
        REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written ────────────────────────────────────────────────────────────
-- One undecided application per account, whatever requests run at the same time.
CREATE UNIQUE INDEX "merchant_applications_one_undecided_key"
    ON "merchant_applications"("applicant_id") WHERE "decided_at" IS NULL;

ALTER TABLE "merchant_applications"
    ADD CONSTRAINT "merchant_applications_note_check" CHECK (
        "note" IS NULL OR length("note") BETWEEN 1 AND 500),
    ADD CONSTRAINT "merchant_applications_decision_check" CHECK (
        ("decided_at" IS NULL AND "outcome" IS NULL AND "decided_by_id" IS NULL
            AND "decision_reason" IS NULL)
        OR ("decided_at" IS NOT NULL AND "outcome" IS NOT NULL AND "decision_reason" IS NOT NULL
            -- Staff decide; only closing (the account was suspended) has no person.
            AND (("outcome" = 'CLOSED') = ("decided_by_id" IS NULL)))),
    -- No one decides their own application.
    ADD CONSTRAINT "merchant_applications_not_own_check" CHECK (
        "decided_by_id" IS NULL OR "decided_by_id" <> "applicant_id");

-- What was sent never changes, and a decision is made once.
CREATE FUNCTION "merchant_applications_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."decided_at" IS NOT NULL THEN
        RAISE EXCEPTION 'a decided application cannot change' USING ERRCODE = 'check_violation';
    END IF;
    IF ROW(NEW."id", NEW."merchant_id", NEW."store_id", NEW."applicant_id", NEW."market_id",
           NEW."city_id", NEW."store_type", NEW."name", NEW."name_ar", NEW."address_text",
           NEW."latitude", NEW."longitude", NEW."phone", NEW."note", NEW."created_at")
       IS DISTINCT FROM
       ROW(OLD."id", OLD."merchant_id", OLD."store_id", OLD."applicant_id", OLD."market_id",
           OLD."city_id", OLD."store_type", OLD."name", OLD."name_ar", OLD."address_text",
           OLD."latitude", OLD."longitude", OLD."phone", OLD."note", OLD."created_at") THEN
        RAISE EXCEPTION 'a submitted application cannot change' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "merchant_applications_guard" BEFORE UPDATE ON "merchant_applications"
    FOR EACH ROW EXECUTE FUNCTION "merchant_applications_guard"();

REVOKE DELETE, TRUNCATE ON "merchant_applications" FROM app_runtime;
