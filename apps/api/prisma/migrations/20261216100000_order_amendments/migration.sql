CREATE TYPE "OrderAmendmentStatus" AS ENUM ('PENDING', 'APPROVED', 'DECLINED', 'EXPIRED');
CREATE TYPE "AmendmentExpiryAction" AS ENUM ('CANCEL', 'REMOVE_AND_CONTINUE');

CREATE TABLE "order_amendments" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "status" "OrderAmendmentStatus" NOT NULL DEFAULT 'PENDING',
    "on_expiry" "AmendmentExpiryAction" NOT NULL,
    "lines" JSONB NOT NULL,
    "unavailable_items" JSONB NOT NULL,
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
    "deadline_at" TIMESTAMPTZ(3) NOT NULL,
    "decided_at" TIMESTAMPTZ(3),
    "decided_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_amendments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_amendments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "order_amendments_amounts_nonnegative" CHECK (
        "items_subtotal_minor" >= 0 AND "merchant_discount_minor" >= 0 AND
        "platform_discount_minor" >= 0 AND "commission_base_minor" >= 0 AND
        "commission_minor" >= 0 AND "delivery_fee_minor" >= 0 AND
        "service_fee_minor" >= 0 AND "tax_minor" >= 0 AND
        "exact_payable_minor" >= 0 AND "payable_minor" >= 0),
    CONSTRAINT "order_amendments_lines_array" CHECK (jsonb_typeof("lines") = 'array' AND jsonb_typeof("unavailable_items") = 'array'),
    CONSTRAINT "order_amendments_decision_fields" CHECK (
        ("status" = 'PENDING' AND "decided_at" IS NULL AND "decided_by" IS NULL) OR
        ("status" <> 'PENDING' AND "decided_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "order_amendments_one_pending" ON "order_amendments"("order_id") WHERE "status" = 'PENDING';
CREATE INDEX "order_amendments_status_deadline_at_idx" ON "order_amendments"("status", "deadline_at");

CREATE FUNCTION "order_amendments_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'amendments are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."payable_minor" > (SELECT "payable_minor" FROM "orders" WHERE "id" = NEW."order_id") THEN
            RAISE EXCEPTION 'amendment exceeds confirmed total' USING ERRCODE = 'check_violation';
        END IF;
    ELSE
        IF OLD."status" <> 'PENDING' OR NEW."status" = 'PENDING' OR
           (to_jsonb(NEW) - ARRAY['status', 'decided_at', 'decided_by']) <>
           (to_jsonb(OLD) - ARRAY['status', 'decided_at', 'decided_by']) THEN
            RAISE EXCEPTION 'amendment proposal and decision are immutable' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "order_amendments_guard" BEFORE INSERT OR UPDATE OR DELETE ON "order_amendments"
    FOR EACH ROW EXECUTE FUNCTION "order_amendments_guard"();
CREATE TRIGGER "order_amendments_no_truncate" BEFORE TRUNCATE ON "order_amendments"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
REVOKE DELETE, TRUNCATE ON "order_amendments" FROM app_runtime;
