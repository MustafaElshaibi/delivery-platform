-- CreateEnum
CREATE TYPE "MerchantDocumentType" AS ENUM ('COMMERCIAL_REGISTRATION', 'OWNER_ID', 'TAX_CERTIFICATE', 'OTHER');
CREATE TYPE "MerchantDocumentStatus" AS ENUM ('SUBMITTED', 'ACCEPTED', 'REJECTED');

-- CreateTable
CREATE TABLE "merchant_documents" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "file_id" UUID NOT NULL,
    "type" "MerchantDocumentType" NOT NULL,
    "status" "MerchantDocumentStatus" NOT NULL DEFAULT 'SUBMITTED',
    "uploaded_by_id" UUID NOT NULL,
    "reviewed_by_id" UUID,
    "review_reason" TEXT,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "merchant_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "merchant_documents_file_id_key" ON "merchant_documents"("file_id");
CREATE INDEX "merchant_documents_merchant_id_created_at_idx" ON "merchant_documents"("merchant_id", "created_at");

-- AddForeignKey
ALTER TABLE "merchant_documents" ADD CONSTRAINT "merchant_documents_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written (T-MERCHANT-005, D-022) ────────────────────────────────────
ALTER TABLE "merchant_documents"
    ADD CONSTRAINT "merchant_documents_review_check" CHECK (
        ("status" = 'SUBMITTED' AND "reviewed_by_id" IS NULL AND "reviewed_at" IS NULL
            AND "review_reason" IS NULL)
        OR ("status" <> 'SUBMITTED' AND "reviewed_by_id" IS NOT NULL AND "reviewed_at" IS NOT NULL
            AND "review_reason" IS NOT NULL AND length("review_reason") BETWEEN 3 AND 500));

-- A document is reviewed once; what it is never changes.
CREATE FUNCTION "merchant_documents_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status" <> 'SUBMITTED' THEN
        RAISE EXCEPTION 'a reviewed document is final' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."merchant_id" IS DISTINCT FROM OLD."merchant_id"
        OR NEW."file_id" IS DISTINCT FROM OLD."file_id"
        OR NEW."type" IS DISTINCT FROM OLD."type"
        OR NEW."uploaded_by_id" IS DISTINCT FROM OLD."uploaded_by_id"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
        RAISE EXCEPTION 'merchant document facts cannot change' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "merchant_documents_guard" BEFORE UPDATE ON "merchant_documents"
    FOR EACH ROW EXECUTE FUNCTION "merchant_documents_guard"();

-- Documents are kept until a retention review (D-023); the runtime role cannot remove them.
REVOKE DELETE, TRUNCATE ON "merchant_documents" FROM app_runtime;
