-- CreateTable
CREATE TABLE "delivery_custody_transfers" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "from_assignment_id" UUID NOT NULL,
    "to_assignment_id" UUID NOT NULL,
    "from_courier_id" UUID NOT NULL,
    "to_courier_id" UUID NOT NULL,
    "delivery_status" "DeliveryStatus" NOT NULL,
    "payment_status" TEXT,
    "expected_cash_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "recorded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_custody_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "delivery_custody_transfers_from_assignment_id_key" ON "delivery_custody_transfers"("from_assignment_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_custody_transfers_to_assignment_id_key" ON "delivery_custody_transfers"("to_assignment_id");

-- CreateIndex
CREATE INDEX "delivery_custody_transfers_delivery_id_created_at_idx" ON "delivery_custody_transfers"("delivery_id", "created_at");

-- AddForeignKey
ALTER TABLE "delivery_custody_transfers" ADD CONSTRAINT "delivery_custody_transfers_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_custody_transfers" ADD CONSTRAINT "delivery_custody_transfers_from_assignment_id_fkey" FOREIGN KEY ("from_assignment_id") REFERENCES "delivery_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_custody_transfers" ADD CONSTRAINT "delivery_custody_transfers_to_assignment_id_fkey" FOREIGN KEY ("to_assignment_id") REFERENCES "delivery_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-DELIVERY-007; D-008, D-009) ──────────────────────────────

ALTER TABLE "delivery_custody_transfers"
    ADD CONSTRAINT "delivery_custody_transfers_couriers_check"
        CHECK ("from_courier_id" <> "to_courier_id" AND "from_assignment_id" <> "to_assignment_id"),
    -- Before pickup the courier is released instead: goods are not in anyone's custody yet.
    ADD CONSTRAINT "delivery_custody_transfers_status_check"
        CHECK ("delivery_status" IN ('PICKED_UP', 'EN_ROUTE')),
    ADD CONSTRAINT "delivery_custody_transfers_cash_check" CHECK ("expected_cash_minor" >= 0),
    ADD CONSTRAINT "delivery_custody_transfers_text_check" CHECK (
        length(btrim("reason")) BETWEEN 3 AND 300 AND length(btrim("evidence")) BETWEEN 3 AND 1000);

CREATE TRIGGER "delivery_custody_transfers_immutable" BEFORE UPDATE OR DELETE ON "delivery_custody_transfers"
    FOR EACH ROW EXECUTE FUNCTION "delivery_records_immutable"();
CREATE TRIGGER "delivery_custody_transfers_no_truncate" BEFORE TRUNCATE ON "delivery_custody_transfers"
    FOR EACH STATEMENT EXECUTE FUNCTION "delivery_records_immutable"();

REVOKE UPDATE, DELETE, TRUNCATE ON "delivery_custody_transfers" FROM app_runtime;
