-- T-DELIVERY-014 (D-009): photos or PDF attached to a delivery incident. What was attached never
-- changes; a wrong file is superseded with a reason and kept.

-- CreateEnum
CREATE TYPE "IncidentEvidenceUploader" AS ENUM ('COURIER', 'STAFF');

-- CreateTable
CREATE TABLE "delivery_incident_evidence" (
    "id" UUID NOT NULL,
    "incident_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "uploader" "IncidentEvidenceUploader" NOT NULL,
    "uploaded_by" UUID NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "superseded_at" TIMESTAMPTZ(3),
    "superseded_by" UUID,
    "supersede_reason" TEXT,

    CONSTRAINT "delivery_incident_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "delivery_incident_evidence_file_id_key" ON "delivery_incident_evidence"("file_id");

-- CreateIndex
CREATE INDEX "delivery_incident_evidence_incident_id_created_at_idx" ON "delivery_incident_evidence"("incident_id", "created_at");

-- AddForeignKey
ALTER TABLE "delivery_incident_evidence" ADD CONSTRAINT "delivery_incident_evidence_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "delivery_incidents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written ─────────────────────────────────────────────────────────────

ALTER TABLE "delivery_incident_evidence"
    ADD CONSTRAINT "delivery_incident_evidence_note_check"
        CHECK ("note" IS NULL OR length("note") <= 500),
    ADD CONSTRAINT "delivery_incident_evidence_superseded_check" CHECK (
        ("superseded_at" IS NULL) = ("superseded_by" IS NULL)
        AND ("superseded_at" IS NULL) = ("supersede_reason" IS NULL)
        AND ("supersede_reason" IS NULL OR length(btrim("supersede_reason")) BETWEEN 3 AND 500));

-- The only change is superseding, once. Nothing is deleted.
CREATE FUNCTION "delivery_incident_evidence_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD."superseded_at" IS NULL AND NEW."superseded_at" IS NOT NULL
       AND (to_jsonb(NEW) - ARRAY['superseded_at', 'superseded_by', 'supersede_reason'])
         = (to_jsonb(OLD) - ARRAY['superseded_at', 'superseded_by', 'supersede_reason']) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'attached incident evidence is immutable (% on %)', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "delivery_incident_evidence_guard" BEFORE UPDATE OR DELETE ON "delivery_incident_evidence"
    FOR EACH ROW EXECUTE FUNCTION "delivery_incident_evidence_guard"();
CREATE TRIGGER "delivery_incident_evidence_no_truncate" BEFORE TRUNCATE ON "delivery_incident_evidence"
    FOR EACH STATEMENT EXECUTE FUNCTION "delivery_incident_evidence_guard"();
REVOKE DELETE, TRUNCATE ON "delivery_incident_evidence" FROM app_runtime;
