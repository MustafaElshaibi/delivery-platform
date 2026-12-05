-- D-021 (T-ORDER-009): staff reviews that lift a customer's no-show block on cash orders.
CREATE TABLE "cash_block_lifts" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "lifted_by" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_block_lifts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cash_block_lifts_reason_check" CHECK (length(btrim("reason")) BETWEEN 3 AND 500)
);

CREATE INDEX "cash_block_lifts_customer_id_created_at_idx" ON "cash_block_lifts"("customer_id", "created_at");

-- Append-only for the runtime role.
REVOKE UPDATE, DELETE, TRUNCATE ON "cash_block_lifts" FROM app_runtime;
