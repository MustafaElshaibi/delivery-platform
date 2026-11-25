-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('AWAITING_PAYMENT', 'PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'COMPLETED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'FULFILLMENT_FAILED');

-- CreateEnum
CREATE TYPE "OrderActorType" AS ENUM ('CUSTOMER', 'MERCHANT', 'SUPPORT', 'ADMIN', 'SYSTEM');

-- CreateEnum
CREATE TYPE "MissingItemsPolicy" AS ENUM ('REMOVE_AND_CONTINUE', 'ASK_ME', 'CANCEL_ORDER');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('EXPECTED', 'COLLECTED', 'VOIDED', 'NOT_COLLECTED', 'PENDING', 'REQUIRES_ACTION', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'EXPIRED', 'UNKNOWN');

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "quote_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "status" "OrderStatus" NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "payment_method" "PaymentMethod" NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "address_id" UUID NOT NULL,
    "address_label" TEXT NOT NULL,
    "address_details" TEXT NOT NULL,
    "courier_notes" TEXT,
    "contact_name" TEXT,
    "contact_phone" TEXT NOT NULL,
    "delivery_lat" DOUBLE PRECISION NOT NULL,
    "delivery_lng" DOUBLE PRECISION NOT NULL,
    "service_area_id" UUID NOT NULL,
    "notes" TEXT,
    "missing_items_policy" "MissingItemsPolicy",
    "delivery_mode" "DeliveryMode" NOT NULL,
    "inventory_mode" "InventoryMode" NOT NULL,
    "prep_time_minutes" INTEGER NOT NULL,
    "items_subtotal_minor" BIGINT NOT NULL,
    "merchant_discount_minor" BIGINT NOT NULL,
    "platform_discount_minor" BIGINT NOT NULL,
    "commission_base_minor" BIGINT NOT NULL,
    "commission_minor" BIGINT NOT NULL,
    "delivery_fee_minor" BIGINT NOT NULL,
    "service_fee_minor" BIGINT NOT NULL,
    "tax_minor" BIGINT NOT NULL,
    "exact_payable_minor" BIGINT NOT NULL,
    "cash_rounding_minor" BIGINT NOT NULL,
    "payable_minor" BIGINT NOT NULL,
    "delivery_fee_rule_id" UUID NOT NULL,
    "delivery_fee_rule_version" INTEGER NOT NULL,
    "commission_rule_id" UUID NOT NULL,
    "commission_rule_version" INTEGER NOT NULL,
    "commission_strategy" "CommissionStrategy" NOT NULL,
    "commission_rate_bps" INTEGER,
    "commission_fixed_minor" BIGINT,
    "placed_at" TIMESTAMPTZ(3),
    "acceptance_deadline" TIMESTAMPTZ(3),
    "reminder_at" TIMESTAMPTZ(3),
    "payment_deadline" TIMESTAMPTZ(3),
    "closed_reason" TEXT,
    "closed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "product_id" UUID,
    "variant_id" UUID,
    "product_name" TEXT NOT NULL,
    "product_name_ar" TEXT,
    "variant_name" TEXT,
    "quantity" INTEGER NOT NULL,
    "unit_price_minor" BIGINT NOT NULL,
    "line_total_minor" BIGINT NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_item_options" (
    "id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "option_id" UUID,
    "group_name" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price_minor" BIGINT NOT NULL,

    CONSTRAINT "order_item_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_status_history" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "from_status" "OrderStatus",
    "to_status" "OrderStatus" NOT NULL,
    "actor_type" "OrderActorType" NOT NULL,
    "actor_id" UUID,
    "reason_code" TEXT,
    "note" TEXT,
    "request_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "status" "PaymentStatus" NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "expected_minor" BIGINT NOT NULL,
    "collected_minor" BIGINT,
    "change_returned_minor" BIGINT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "status_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "orders_quote_id_key" ON "orders"("quote_id");

-- CreateIndex
CREATE INDEX "orders_customer_id_created_at_idx" ON "orders"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "orders_store_id_status_idx" ON "orders"("store_id", "status");

-- CreateIndex
CREATE INDEX "orders_status_acceptance_deadline_idx" ON "orders"("status", "acceptance_deadline");

-- CreateIndex
CREATE UNIQUE INDEX "orders_customer_id_idempotency_key_key" ON "orders"("customer_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "order_items_order_id_position_key" ON "order_items"("order_id", "position");

-- CreateIndex
CREATE INDEX "order_item_options_order_item_id_idx" ON "order_item_options"("order_item_id");

-- CreateIndex
CREATE INDEX "order_status_history_order_id_created_at_idx" ON "order_status_history"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "payments_order_id_idx" ON "payments"("order_id");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "price_quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_item_options" ADD CONSTRAINT "order_item_options_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-ORDER-002/004/006, T-PAY-CASH-001; D-003a, D-005, D-006) ─

ALTER TABLE "orders"
    ADD CONSTRAINT "orders_amounts_check" CHECK (
        "items_subtotal_minor" BETWEEN 0 AND 1000000000000000
        AND "merchant_discount_minor" BETWEEN 0 AND 1000000000000000
        AND "platform_discount_minor" BETWEEN 0 AND 1000000000000000
        AND "commission_base_minor" BETWEEN 0 AND 1000000000000000
        AND "commission_minor" BETWEEN 0 AND "commission_base_minor"
        AND "delivery_fee_minor" BETWEEN 0 AND 1000000000000000
        AND "service_fee_minor" BETWEEN 0 AND 1000000000000000
        AND "tax_minor" BETWEEN 0 AND 1000000000000000
        AND "exact_payable_minor" BETWEEN 0 AND 1000000000000000
        AND "payable_minor" BETWEEN 0 AND 1000000000000000),
    ADD CONSTRAINT "orders_formula_check" CHECK (
        "commission_base_minor" = "items_subtotal_minor" - "merchant_discount_minor"
        AND "exact_payable_minor" = "items_subtotal_minor" - "merchant_discount_minor"
            - "platform_discount_minor" + "delivery_fee_minor" + "service_fee_minor" + "tax_minor"
        AND "payable_minor" = "exact_payable_minor" + "cash_rounding_minor"),
    ADD CONSTRAINT "orders_rounding_check" CHECK ("payment_method" = 'CASH' OR "cash_rounding_minor" = 0),
    ADD CONSTRAINT "orders_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    ADD CONSTRAINT "orders_location_check" CHECK (
        "delivery_lat" BETWEEN -90 AND 90 AND "delivery_lng" BETWEEN -180 AND 180),
    ADD CONSTRAINT "orders_text_check" CHECK (
        length("contact_phone") BETWEEN 5 AND 32
        AND ("notes" IS NULL OR length("notes") <= 500)
        AND length("idempotency_key") BETWEEN 8 AND 128),
    ADD CONSTRAINT "orders_placed_check" CHECK (
        "status" = 'AWAITING_PAYMENT'
        OR ("placed_at" IS NOT NULL AND "acceptance_deadline" IS NOT NULL)),
    ADD CONSTRAINT "orders_closed_check" CHECK (
        ("status" IN ('REJECTED', 'EXPIRED', 'CANCELLED', 'FULFILLMENT_FAILED'))
        = ("closed_reason" IS NOT NULL AND "closed_at" IS NOT NULL)
        OR "status" = 'COMPLETED');

ALTER TABLE "order_items"
    ADD CONSTRAINT "order_items_quantity_check" CHECK ("quantity" BETWEEN 1 AND 1000),
    ADD CONSTRAINT "order_items_amounts_check" CHECK (
        "unit_price_minor" BETWEEN 0 AND 1000000000000000
        AND "line_total_minor" BETWEEN 0 AND 1000000000000000);
ALTER TABLE "order_item_options"
    ADD CONSTRAINT "order_item_options_price_check" CHECK ("price_minor" BETWEEN 0 AND 1000000000000000);

-- Order transitions allowed by D-005 (actors and deadlines are checked by the application, and
-- the acceptance deadline again here): a bug can never move an order along an unapproved edge.
CREATE FUNCTION "orders_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    mutable CONSTANT text[] := ARRAY['status', 'version', 'placed_at', 'acceptance_deadline',
        'reminder_at', 'payment_deadline', 'closed_reason', 'closed_at', 'updated_at'];
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'orders are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (to_jsonb(NEW) - mutable) <> (to_jsonb(OLD) - mutable) THEN
        RAISE EXCEPTION 'the order snapshot is immutable' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."status" <> OLD."status" THEN
        IF NOT (OLD."status", NEW."status") IN (
            ('AWAITING_PAYMENT', 'PLACED'), ('AWAITING_PAYMENT', 'CANCELLED'),
            ('PLACED', 'ACCEPTED'), ('PLACED', 'REJECTED'), ('PLACED', 'EXPIRED'), ('PLACED', 'CANCELLED'),
            ('ACCEPTED', 'PREPARING'), ('ACCEPTED', 'CANCELLED'),
            ('PREPARING', 'READY'), ('PREPARING', 'CANCELLED'),
            ('READY', 'CANCELLED'), ('READY', 'COMPLETED'), ('READY', 'FULFILLMENT_FAILED')
        ) THEN
            RAISE EXCEPTION 'order transition % -> % is not allowed', OLD."status", NEW."status"
                USING ERRCODE = 'check_violation';
        END IF;
        IF OLD."status" = 'PLACED' AND NEW."status" = 'ACCEPTED'
           AND now() >= OLD."acceptance_deadline" THEN
            RAISE EXCEPTION 'acceptance deadline passed' USING ERRCODE = 'check_violation';
        END IF;
        IF OLD."status" = 'PLACED' AND NEW."status" = 'EXPIRED'
           AND now() < OLD."acceptance_deadline" THEN
            RAISE EXCEPTION 'acceptance deadline not reached' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'order version must increase by one' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "orders_guard" BEFORE UPDATE OR DELETE ON "orders"
    FOR EACH ROW EXECUTE FUNCTION "orders_guard"();

-- Line snapshots and history are append-only.
CREATE FUNCTION "order_records_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% rows are immutable (%)', TG_TABLE_NAME, TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "order_items_immutable" BEFORE UPDATE OR DELETE ON "order_items"
    FOR EACH ROW EXECUTE FUNCTION "order_records_immutable"();
CREATE TRIGGER "order_item_options_immutable" BEFORE UPDATE OR DELETE ON "order_item_options"
    FOR EACH ROW EXECUTE FUNCTION "order_records_immutable"();
CREATE TRIGGER "order_status_history_immutable" BEFORE UPDATE OR DELETE ON "order_status_history"
    FOR EACH ROW EXECUTE FUNCTION "order_records_immutable"();
CREATE TRIGGER "orders_no_truncate" BEFORE TRUNCATE ON "orders"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
CREATE TRIGGER "order_items_no_truncate" BEFORE TRUNCATE ON "order_items"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
CREATE TRIGGER "order_item_options_no_truncate" BEFORE TRUNCATE ON "order_item_options"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
CREATE TRIGGER "order_status_history_no_truncate" BEFORE TRUNCATE ON "order_status_history"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();

REVOKE DELETE, TRUNCATE ON "orders" FROM app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON "order_items", "order_item_options", "order_status_history"
    FROM app_runtime;

-- Payments: cash and online state sets never mix; one live obligation per order.
ALTER TABLE "payments"
    ADD CONSTRAINT "payments_state_set_check" CHECK (
        ("method" = 'CASH' AND "status" IN ('EXPECTED', 'COLLECTED', 'VOIDED', 'NOT_COLLECTED'))
        OR ("method" = 'ONLINE' AND "status" IN ('PENDING', 'REQUIRES_ACTION', 'AUTHORIZED',
            'CAPTURED', 'FAILED', 'EXPIRED', 'VOIDED', 'UNKNOWN'))),
    ADD CONSTRAINT "payments_amounts_check" CHECK (
        "expected_minor" BETWEEN 0 AND 1000000000000000
        AND ("collected_minor" IS NULL OR "collected_minor" BETWEEN 0 AND 1000000000000000)
        AND ("change_returned_minor" IS NULL OR "change_returned_minor" BETWEEN 0 AND 1000000000000000)),
    ADD CONSTRAINT "payments_collected_check" CHECK (("status" = 'COLLECTED') = ("collected_minor" IS NOT NULL)),
    ADD CONSTRAINT "payments_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');

CREATE UNIQUE INDEX "payments_one_live_per_order" ON "payments" ("order_id")
    WHERE "status" NOT IN ('VOIDED', 'FAILED', 'EXPIRED');

-- Cash payments only move forward from EXPECTED (D-005).
CREATE FUNCTION "payments_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'payments are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."order_id" <> OLD."order_id" OR NEW."method" <> OLD."method"
       OR NEW."currency" <> OLD."currency"
       OR NEW."market_id" <> OLD."market_id" THEN
        RAISE EXCEPTION 'payment identity is immutable' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."status" <> OLD."status" AND OLD."method" = 'CASH' AND OLD."status" <> 'EXPECTED' THEN
        RAISE EXCEPTION 'cash payment % is final', OLD."status" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "payments_guard" BEFORE UPDATE OR DELETE ON "payments"
    FOR EACH ROW EXECUTE FUNCTION "payments_guard"();
REVOKE DELETE, TRUNCATE ON "payments" FROM app_runtime;
