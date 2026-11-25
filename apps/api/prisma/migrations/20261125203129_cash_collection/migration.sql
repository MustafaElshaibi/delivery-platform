-- CreateEnum
CREATE TYPE "CollectionOutcome" AS ENUM ('EXACT', 'SHORT', 'OVER', 'DISPUTED');

-- CreateEnum
CREATE TYPE "DiscrepancyKind" AS ENUM ('CUSTOMER_COLLECTION_SHORTAGE', 'OVERPAYMENT_KEPT', 'DISPUTED_COLLECTION');

-- CreateEnum
CREATE TYPE "DiscrepancyStatus" AS ENUM ('OPEN', 'RESOLVED');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "collected_at" TIMESTAMPTZ(3),
ADD COLUMN     "collected_by" UUID,
ADD COLUMN     "collection_outcome" "CollectionOutcome";

-- CreateTable
CREATE TABLE "cash_discrepancies" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "kind" "DiscrepancyKind" NOT NULL,
    "status" "DiscrepancyStatus" NOT NULL DEFAULT 'OPEN',
    "expected_minor" BIGINT NOT NULL,
    "collected_minor" BIGINT NOT NULL,
    "difference_minor" BIGINT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "cash_discrepancies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cash_discrepancies_status_created_at_idx" ON "cash_discrepancies"("status", "created_at");

-- AddForeignKey
ALTER TABLE "cash_discrepancies" ADD CONSTRAINT "cash_discrepancies_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-PAY-CASH-002; D-005, D-012) ─────────────────────────────

-- A collection records its outcome, time and courier; nothing else does.
ALTER TABLE "payments"
    ADD CONSTRAINT "payments_collection_check" CHECK (
        ("status" = 'COLLECTED')
        = ("collection_outcome" IS NOT NULL AND "collected_at" IS NOT NULL));

ALTER TABLE "cash_discrepancies"
    ADD CONSTRAINT "cash_discrepancies_amounts_check" CHECK (
        "expected_minor" BETWEEN 0 AND 1000000000000000
        AND "collected_minor" BETWEEN 0 AND 1000000000000000
        AND "difference_minor" = "collected_minor" - "expected_minor"),
    ADD CONSTRAINT "cash_discrepancies_resolved_check"
        CHECK (("status" = 'RESOLVED') = ("resolved_at" IS NOT NULL));

REVOKE DELETE, TRUNCATE ON "cash_discrepancies" FROM app_runtime;
