-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'ONLINE');

-- CreateTable
CREATE TABLE "carts" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "carts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cart_items" (
    "id" UUID NOT NULL,
    "cart_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "variant_id" UUID,
    "option_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "quantity" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cart_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_quotes" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "address_id" UUID NOT NULL,
    "service_area_id" UUID NOT NULL,
    "payment_method" "PaymentMethod" NOT NULL,
    "cart_hash" TEXT NOT NULL,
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
    "delivery_fee_rule_id" UUID NOT NULL,
    "delivery_fee_rule_version" INTEGER NOT NULL,
    "commission_rule_id" UUID NOT NULL,
    "commission_rule_version" INTEGER NOT NULL,
    "commission_strategy" "CommissionStrategy" NOT NULL,
    "commission_rate_bps" INTEGER,
    "commission_fixed_minor" BIGINT,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "carts_customer_id_key" ON "carts"("customer_id");

-- CreateIndex
CREATE INDEX "cart_items_cart_id_idx" ON "cart_items"("cart_id");

-- CreateIndex
CREATE INDEX "price_quotes_customer_id_created_at_idx" ON "price_quotes"("customer_id", "created_at");

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_quotes" ADD CONSTRAINT "price_quotes_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-CART-001, T-PRICING-002, D-003a, D-016) ─────────────────

ALTER TABLE "cart_items"
    ADD CONSTRAINT "cart_items_quantity_check" CHECK ("quantity" BETWEEN 1 AND 1000),
    ADD CONSTRAINT "cart_items_options_check" CHECK (cardinality("option_ids") <= 50);

-- Every amount is within 0 … 10^15 except the signed rounding line; the stored components must
-- satisfy the approved formula, so a quote can never be written inconsistent.
ALTER TABLE "price_quotes"
    ADD CONSTRAINT "price_quotes_amounts_check" CHECK (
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
    ADD CONSTRAINT "price_quotes_formula_check" CHECK (
        "commission_base_minor" = "items_subtotal_minor" - "merchant_discount_minor"
        AND "exact_payable_minor" = "items_subtotal_minor" - "merchant_discount_minor"
            - "platform_discount_minor" + "delivery_fee_minor" + "service_fee_minor" + "tax_minor"
        AND "payable_minor" = "exact_payable_minor" + "cash_rounding_minor"),
    ADD CONSTRAINT "price_quotes_rounding_check" CHECK (
        "payment_method" = 'CASH' OR "cash_rounding_minor" = 0),
    ADD CONSTRAINT "price_quotes_commission_check" CHECK (
        ("commission_strategy" = 'PERCENTAGE' AND "commission_rate_bps" BETWEEN 0 AND 10000
            AND "commission_fixed_minor" IS NULL)
        OR ("commission_strategy" = 'FIXED' AND "commission_rate_bps" IS NULL
            AND "commission_fixed_minor" IS NOT NULL)),
    ADD CONSTRAINT "price_quotes_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    ADD CONSTRAINT "price_quotes_expiry_check" CHECK ("expires_at" > "created_at");

-- Orders reference the quote they were confirmed against: quotes never change.
CREATE FUNCTION "price_quotes_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'price quotes are immutable (% on %)', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "price_quotes_immutable" BEFORE UPDATE ON "price_quotes"
    FOR EACH ROW EXECUTE FUNCTION "price_quotes_immutable"();

REVOKE UPDATE ON "price_quotes" FROM app_runtime;
