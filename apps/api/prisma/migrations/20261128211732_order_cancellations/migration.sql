-- CreateEnum
CREATE TYPE "InventoryDisposition" AS ENUM ('RELEASED', 'WRITTEN_OFF');

-- CreateEnum
CREATE TYPE "CancellationPaymentConsequence" AS ENUM ('CASH_VOIDED');

-- CreateTable
CREATE TABLE "order_cancellations" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "from_status" "OrderStatus" NOT NULL,
    "actor_type" "OrderActorType" NOT NULL,
    "actor_id" UUID NOT NULL,
    "reason_code" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "inventory_disposition" "InventoryDisposition" NOT NULL,
    "payment_consequence" "CancellationPaymentConsequence" NOT NULL,
    "delivery_id" UUID,
    "delivery_status" TEXT,
    "courier_id" UUID,
    "responsible_party" "ResponsibleParty" NOT NULL DEFAULT 'UNDETERMINED',
    "compensation_review" BOOLEAN NOT NULL DEFAULT true,
    "request_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_cancellations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "order_cancellations_order_id_key" ON "order_cancellations"("order_id");

-- CreateIndex
CREATE INDEX "order_cancellations_created_at_idx" ON "order_cancellations"("created_at");

-- AddForeignKey
ALTER TABLE "order_cancellations" ADD CONSTRAINT "order_cancellations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written (T-ORDER-005, D-007, ADR-0019) ─────────────────────────────
-- Written with explicit IS NOT NULL: a CHECK that evaluates to NULL passes.
ALTER TABLE "order_cancellations"
    ADD CONSTRAINT "order_cancellations_staff_check" CHECK (
        "actor_type" IN ('SUPPORT', 'ADMIN')
        AND "from_status" IN ('AWAITING_PAYMENT', 'PLACED', 'ACCEPTED', 'PREPARING', 'READY')),
    ADD CONSTRAINT "order_cancellations_reason_check" CHECK (
        "reason_code" IS NOT NULL AND "reason_code" ~ '^[A-Z][A-Z_]{2,39}$'
        AND "note" IS NOT NULL AND length(trim("note")) >= 3),
    -- Nothing is prepared before acceptance, so such goods are always usable (D-010).
    ADD CONSTRAINT "order_cancellations_disposition_check" CHECK (
        "from_status" NOT IN ('AWAITING_PAYMENT', 'PLACED')
        OR "inventory_disposition" = 'RELEASED'),
    -- A delivery status only with a delivery, and only states before pickup.
    ADD CONSTRAINT "order_cancellations_delivery_check" CHECK (
        ("delivery_id" IS NULL AND "delivery_status" IS NULL AND "courier_id" IS NULL)
        OR ("delivery_id" IS NOT NULL AND "delivery_status" IS NOT NULL
            AND "delivery_status" IN ('PENDING', 'SEARCHING', 'ASSIGNED', 'AT_STORE')));

-- The record of a cancellation never changes and is never removed.
REVOKE UPDATE, DELETE, TRUNCATE ON "order_cancellations" FROM app_runtime;
