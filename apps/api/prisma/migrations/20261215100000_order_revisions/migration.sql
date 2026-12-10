-- D-015: append-only effective snapshots. The original orders/order_items rows remain immutable.
CREATE TABLE "order_revisions" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "revision_number" INTEGER NOT NULL,
    "lines" JSONB NOT NULL,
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
    "reason_code" TEXT NOT NULL,
    "actor_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_revisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_revisions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "order_revisions_order_id_revision_number_key" UNIQUE ("order_id", "revision_number"),
    CONSTRAINT "order_revisions_revision_positive" CHECK ("revision_number" > 0),
    CONSTRAINT "order_revisions_amounts_nonnegative" CHECK (
        "items_subtotal_minor" >= 0 AND "merchant_discount_minor" >= 0 AND
        "platform_discount_minor" >= 0 AND "commission_base_minor" >= 0 AND
        "commission_minor" >= 0 AND "delivery_fee_minor" >= 0 AND
        "service_fee_minor" >= 0 AND "tax_minor" >= 0 AND
        "exact_payable_minor" >= 0 AND "payable_minor" >= 0),
    CONSTRAINT "order_revisions_lines_array" CHECK (jsonb_typeof("lines") = 'array')
);

CREATE FUNCTION "order_revision_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."payable_minor" > (SELECT "payable_minor" FROM "orders" WHERE "id" = NEW."order_id") THEN
        RAISE EXCEPTION 'revision exceeds confirmed total' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "order_revision_guard" BEFORE INSERT ON "order_revisions"
    FOR EACH ROW EXECUTE FUNCTION "order_revision_guard"();
CREATE TRIGGER "order_revisions_immutable" BEFORE UPDATE OR DELETE ON "order_revisions"
    FOR EACH ROW EXECUTE FUNCTION "order_records_immutable"();
CREATE TRIGGER "order_revisions_no_truncate" BEFORE TRUNCATE ON "order_revisions"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
REVOKE UPDATE, DELETE, TRUNCATE ON "order_revisions" FROM app_runtime;
