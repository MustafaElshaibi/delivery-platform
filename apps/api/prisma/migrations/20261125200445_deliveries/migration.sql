-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'SEARCHING', 'ASSIGNED', 'AT_STORE', 'PICKED_UP', 'EN_ROUTE', 'DELIVERED', 'FAILED', 'RETURNED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DeliveryActorType" AS ENUM ('COURIER', 'MERCHANT', 'SUPPORT', 'ADMIN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "AssignmentStatus" AS ENUM ('ACTIVE', 'RELEASED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "OfferStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "deliveries" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "mode" "DeliveryMode" NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 0,
    "courier_id" UUID,
    "assignment_id" UUID,
    "dispatch_at" TIMESTAMPTZ(3) NOT NULL,
    "searching_since" TIMESTAMPTZ(3),
    "offers_made" INTEGER NOT NULL DEFAULT 0,
    "escalated_at" TIMESTAMPTZ(3),
    "escalation_reason" TEXT,
    "pickup_lat" DOUBLE PRECISION NOT NULL,
    "pickup_lng" DOUBLE PRECISION NOT NULL,
    "dropoff_lat" DOUBLE PRECISION NOT NULL,
    "dropoff_lng" DOUBLE PRECISION NOT NULL,
    "expected_cash_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "closed_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_assignments" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "offer_id" UUID,
    "status" "AssignmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "payout_minor" BIGINT,
    "assigned_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "end_reason" TEXT,

    CONSTRAINT "delivery_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_offers" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "status" "OfferStatus" NOT NULL DEFAULT 'PENDING',
    "distance_m" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "responded_at" TIMESTAMPTZ(3),

    CONSTRAINT "delivery_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_status_history" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "from_status" "DeliveryStatus",
    "to_status" "DeliveryStatus" NOT NULL,
    "actor_type" "DeliveryActorType" NOT NULL,
    "actor_id" UUID,
    "reason_code" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "deliveries_status_dispatch_at_idx" ON "deliveries"("status", "dispatch_at");

-- CreateIndex
CREATE INDEX "deliveries_store_id_status_idx" ON "deliveries"("store_id", "status");

-- CreateIndex
CREATE INDEX "delivery_assignments_delivery_id_idx" ON "delivery_assignments"("delivery_id");

-- CreateIndex
CREATE INDEX "delivery_assignments_courier_id_assigned_at_idx" ON "delivery_assignments"("courier_id", "assigned_at");

-- CreateIndex
CREATE INDEX "delivery_offers_delivery_id_idx" ON "delivery_offers"("delivery_id");

-- CreateIndex
CREATE INDEX "delivery_offers_status_expires_at_idx" ON "delivery_offers"("status", "expires_at");

-- CreateIndex
CREATE INDEX "delivery_status_history_delivery_id_created_at_idx" ON "delivery_status_history"("delivery_id", "created_at");

-- AddForeignKey
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "courier_profiles"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_assignments" ADD CONSTRAINT "delivery_assignments_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_assignments" ADD CONSTRAINT "delivery_assignments_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "courier_profiles"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_offers" ADD CONSTRAINT "delivery_offers_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_offers" ADD CONSTRAINT "delivery_offers_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "courier_profiles"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_status_history" ADD CONSTRAINT "delivery_status_history_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-DELIVERY-003…007; D-005, D-008, D-012) ──────────────────

ALTER TABLE "deliveries"
    ADD CONSTRAINT "deliveries_cash_check" CHECK ("expected_cash_minor" BETWEEN 0 AND 1000000000000000),
    ADD CONSTRAINT "deliveries_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    ADD CONSTRAINT "deliveries_points_check" CHECK (
        "pickup_lat" BETWEEN -90 AND 90 AND "pickup_lng" BETWEEN -180 AND 180
        AND "dropoff_lat" BETWEEN -90 AND 90 AND "dropoff_lng" BETWEEN -180 AND 180),
    ADD CONSTRAINT "deliveries_offers_check" CHECK ("offers_made" >= 0),
    -- A courier is attached exactly while a delivery is assigned to someone.
    ADD CONSTRAINT "deliveries_courier_check" CHECK (
        ("status" IN ('ASSIGNED', 'AT_STORE', 'PICKED_UP', 'EN_ROUTE'))
        = ("courier_id" IS NOT NULL AND "assignment_id" IS NOT NULL)
        OR "status" IN ('DELIVERED', 'FAILED', 'RETURNED'));

-- One live delivery per order; one active delivery per courier (D-008, MVP).
CREATE UNIQUE INDEX "deliveries_one_live_per_order" ON "deliveries" ("order_id")
    WHERE "status" NOT IN ('CANCELLED', 'FAILED', 'RETURNED');
CREATE UNIQUE INDEX "deliveries_one_active_per_courier" ON "deliveries" ("courier_id")
    WHERE "status" IN ('ASSIGNED', 'AT_STORE', 'PICKED_UP', 'EN_ROUTE');

-- Offers: one PENDING per delivery and per courier; one ACCEPTED per delivery.
CREATE UNIQUE INDEX "delivery_offers_one_pending_per_delivery" ON "delivery_offers" ("delivery_id")
    WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "delivery_offers_one_pending_per_courier" ON "delivery_offers" ("courier_id")
    WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "delivery_offers_one_accepted_per_delivery" ON "delivery_offers" ("delivery_id")
    WHERE "status" = 'ACCEPTED';
ALTER TABLE "delivery_offers"
    ADD CONSTRAINT "delivery_offers_distance_check" CHECK ("distance_m" >= 0),
    ADD CONSTRAINT "delivery_offers_responded_check" CHECK (("status" = 'PENDING') = ("responded_at" IS NULL));

-- Assignments: one ACTIVE per delivery; ended ones say why.
CREATE UNIQUE INDEX "delivery_assignments_one_active" ON "delivery_assignments" ("delivery_id")
    WHERE "status" = 'ACTIVE';
ALTER TABLE "delivery_assignments"
    ADD CONSTRAINT "delivery_assignments_end_check"
        CHECK (("status" = 'ACTIVE') = ("ended_at" IS NULL AND "end_reason" IS NULL)),
    ADD CONSTRAINT "delivery_assignments_payout_check"
        CHECK ("payout_minor" IS NULL OR "payout_minor" BETWEEN 0 AND 1000000000000000);

-- Only the approved D-005 delivery edges; version +1 per transition; never deleted.
CREATE FUNCTION "deliveries_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'deliveries are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."order_id" <> OLD."order_id" OR NEW."store_id" <> OLD."store_id"
       OR NEW."market_id" <> OLD."market_id" OR NEW."expected_cash_minor" <> OLD."expected_cash_minor"
       OR NEW."dropoff_lat" <> OLD."dropoff_lat" OR NEW."dropoff_lng" <> OLD."dropoff_lng" THEN
        RAISE EXCEPTION 'the delivery snapshot is immutable' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."status" <> OLD."status" THEN
        IF NOT (OLD."status", NEW."status") IN (
            ('PENDING', 'SEARCHING'), ('SEARCHING', 'ASSIGNED'),
            ('ASSIGNED', 'SEARCHING'), ('ASSIGNED', 'AT_STORE'),
            ('AT_STORE', 'SEARCHING'), ('AT_STORE', 'PICKED_UP'),
            ('PICKED_UP', 'EN_ROUTE'), ('EN_ROUTE', 'DELIVERED'),
            ('PICKED_UP', 'FAILED'), ('EN_ROUTE', 'FAILED'), ('FAILED', 'RETURNED'),
            ('PENDING', 'CANCELLED'), ('SEARCHING', 'CANCELLED'),
            ('ASSIGNED', 'CANCELLED'), ('AT_STORE', 'CANCELLED')
        ) THEN
            RAISE EXCEPTION 'delivery transition % -> % is not allowed', OLD."status", NEW."status"
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'delivery version must increase by one' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "deliveries_guard" BEFORE UPDATE OR DELETE ON "deliveries"
    FOR EACH ROW EXECUTE FUNCTION "deliveries_guard"();

CREATE FUNCTION "delivery_records_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% rows are append-only (%)', TG_TABLE_NAME, TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "delivery_status_history_immutable" BEFORE UPDATE OR DELETE ON "delivery_status_history"
    FOR EACH ROW EXECUTE FUNCTION "delivery_records_immutable"();
CREATE TRIGGER "delivery_status_history_no_truncate" BEFORE TRUNCATE ON "delivery_status_history"
    FOR EACH STATEMENT EXECUTE FUNCTION "delivery_records_immutable"();
CREATE TRIGGER "deliveries_no_truncate" BEFORE TRUNCATE ON "deliveries"
    FOR EACH STATEMENT EXECUTE FUNCTION "delivery_records_immutable"();

REVOKE DELETE, TRUNCATE ON "deliveries", "delivery_assignments", "delivery_offers" FROM app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON "delivery_status_history" FROM app_runtime;
