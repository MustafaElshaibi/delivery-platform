-- CreateEnum
CREATE TYPE "DeliveryConfirmationStatus" AS ENUM ('PENDING', 'ACTIVE', 'CONFIRMED', 'LOCKED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "HandoverConfirmationMethod" AS ENUM ('PIN', 'SUPPORT');

-- AlterTable
ALTER TABLE "deliveries" ADD COLUMN     "pin_required" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "delivery_confirmations" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "assignment_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "status" "DeliveryConfirmationStatus" NOT NULL DEFAULT 'PENDING',
    "pin_hash" TEXT,
    "issued_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "issue_count" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL,
    "validity_minutes" INTEGER NOT NULL,
    "method" "HandoverConfirmationMethod",
    "confirmed_at" TIMESTAMPTZ(3),
    "confirmed_by" UUID,
    "support_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "delivery_confirmations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "delivery_confirmations_assignment_id_key" ON "delivery_confirmations"("assignment_id");

-- CreateIndex
CREATE INDEX "delivery_confirmations_delivery_id_idx" ON "delivery_confirmations"("delivery_id");

-- AddForeignKey
ALTER TABLE "delivery_confirmations" ADD CONSTRAINT "delivery_confirmations_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_confirmations" ADD CONSTRAINT "delivery_confirmations_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "delivery_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written (T-DELIVERY-009, D-025, ADR-0018) ──────────────────────────
ALTER TABLE "delivery_confirmations"
    ADD CONSTRAINT "delivery_confirmations_limits_check" CHECK (
        "max_attempts" BETWEEN 1 AND 10
        AND "validity_minutes" BETWEEN 5 AND 1440
        AND "attempts" BETWEEN 0 AND "max_attempts"
        AND "issue_count" >= 0),
    -- A stored hash is a 64-character hex HMAC-SHA-256, never a code.
    ADD CONSTRAINT "delivery_confirmations_hash_check"
        CHECK ("pin_hash" IS NULL OR "pin_hash" ~ '^[0-9a-f]{64}$'),
    -- Each status carries exactly the fields it needs. Written with explicit IS NOT NULL:
    -- a CHECK that evaluates to NULL passes.
    ADD CONSTRAINT "delivery_confirmations_state_check" CHECK (
        ("status" = 'PENDING'
            AND "pin_hash" IS NULL AND "issued_at" IS NULL AND "expires_at" IS NULL
            AND "issue_count" = 0 AND "attempts" = 0
            AND "method" IS NULL AND "confirmed_at" IS NULL AND "confirmed_by" IS NULL
            AND "support_reason" IS NULL)
        OR ("status" = 'ACTIVE'
            AND "pin_hash" IS NOT NULL AND "issued_at" IS NOT NULL AND "expires_at" IS NOT NULL
            AND "expires_at" > "issued_at" AND "issue_count" >= 1
            AND "attempts" < "max_attempts"
            AND "method" IS NULL AND "confirmed_at" IS NULL AND "confirmed_by" IS NULL
            AND "support_reason" IS NULL)
        OR ("status" = 'LOCKED'
            AND "pin_hash" IS NOT NULL AND "attempts" = "max_attempts"
            AND "method" IS NULL AND "confirmed_at" IS NULL AND "confirmed_by" IS NULL
            AND "support_reason" IS NULL)
        OR ("status" = 'SUPERSEDED'
            AND "method" IS NULL AND "confirmed_at" IS NULL AND "confirmed_by" IS NULL
            AND "support_reason" IS NULL)
        OR ("status" = 'CONFIRMED' AND "method" = 'PIN'
            AND "pin_hash" IS NOT NULL AND "confirmed_at" IS NOT NULL AND "confirmed_by" IS NOT NULL
            AND "support_reason" IS NULL)
        OR ("status" = 'CONFIRMED' AND "method" = 'SUPPORT'
            AND "confirmed_at" IS NOT NULL AND "confirmed_by" IS NOT NULL
            AND "support_reason" IS NOT NULL AND length(trim("support_reason")) >= 3));

-- At most one live confirmation per delivery (the current assignment's).
CREATE UNIQUE INDEX "delivery_confirmations_live_idx" ON "delivery_confirmations"("delivery_id")
    WHERE "status" IN ('PENDING', 'ACTIVE', 'LOCKED');

-- Bindings never move, attempts never go down (not even on a re-issue), and a confirmed or
-- superseded row is final.
CREATE FUNCTION "delivery_confirmations_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status" IN ('CONFIRMED', 'SUPERSEDED') THEN
        RAISE EXCEPTION 'a % delivery confirmation is final', OLD."status"
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."delivery_id" IS DISTINCT FROM OLD."delivery_id"
        OR NEW."assignment_id" IS DISTINCT FROM OLD."assignment_id"
        OR NEW."customer_id" IS DISTINCT FROM OLD."customer_id"
        OR NEW."max_attempts" IS DISTINCT FROM OLD."max_attempts"
        OR NEW."validity_minutes" IS DISTINCT FROM OLD."validity_minutes"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
        OR NEW."attempts" < OLD."attempts"
        OR NEW."issue_count" < OLD."issue_count" THEN
        RAISE EXCEPTION 'delivery confirmation bindings and counters cannot be rewound'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "delivery_confirmations_guard" BEFORE UPDATE ON "delivery_confirmations"
    FOR EACH ROW EXECUTE FUNCTION "delivery_confirmations_guard"();
-- Proof of handover is kept with the delivery: the runtime role never deletes it.
REVOKE DELETE, TRUNCATE ON "delivery_confirmations" FROM app_runtime;

-- The requirement is decided when the delivery is created and never changes (DC-004).
CREATE FUNCTION "deliveries_pin_required_fixed"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."pin_required" IS DISTINCT FROM OLD."pin_required" THEN
        RAISE EXCEPTION 'deliveries.pin_required is fixed at creation'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "deliveries_pin_required_fixed" BEFORE UPDATE OF "pin_required" ON "deliveries"
    FOR EACH ROW EXECUTE FUNCTION "deliveries_pin_required_fixed"();
