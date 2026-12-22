-- Delivery receipts and message cost (T-NOTIFY-007, ADR-0026). Additive only.

CREATE TYPE "MessageDeliveryState" AS ENUM ('UNKNOWN', 'ACCEPTED', 'DELIVERED', 'FAILED');

ALTER TABLE "message_delivery_attempts"
    ADD COLUMN "provider_message_hash" TEXT,
    ADD COLUMN "price_amount" TEXT,
    ADD COLUMN "price_currency" TEXT;

CREATE TABLE "message_delivery_receipts" (
    "provider_code" TEXT NOT NULL,
    "provider_message_hash" TEXT NOT NULL,
    "state" "MessageDeliveryState" NOT NULL,
    "price_amount" TEXT,
    "price_currency" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_delivery_receipts_pkey" PRIMARY KEY ("provider_code", "provider_message_hash")
);

-- Only a hash is ever stored, and a price is a plain decimal that casts to numeric exactly.
ALTER TABLE "message_delivery_attempts"
    ADD CONSTRAINT "message_delivery_attempts_hash_check"
        CHECK ("provider_message_hash" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "message_delivery_attempts_price_check"
        CHECK ("price_amount" ~ '^-?[0-9]{1,12}(\.[0-9]{1,10})?$'),
    ADD CONSTRAINT "message_delivery_attempts_currency_check"
        CHECK ("price_currency" IS NULL OR ("price_amount" IS NOT NULL AND "price_currency" ~ '^[A-Z]{3}$'));

ALTER TABLE "message_delivery_receipts"
    ADD CONSTRAINT "message_delivery_receipts_hash_check"
        CHECK ("provider_message_hash" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "message_delivery_receipts_price_check"
        CHECK ("price_amount" ~ '^-?[0-9]{1,12}(\.[0-9]{1,10})?$'),
    ADD CONSTRAINT "message_delivery_receipts_currency_check"
        CHECK ("price_currency" IS NULL OR ("price_amount" IS NOT NULL AND "price_currency" ~ '^[A-Z]{3}$'));

-- A final state is final, and a price once recorded is not rewritten.
CREATE FUNCTION message_delivery_receipts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."state" IN ('DELIVERED', 'FAILED') AND NEW."state" <> OLD."state" THEN
        RAISE EXCEPTION 'a final delivery state cannot change';
    END IF;
    IF OLD."price_amount" IS NOT NULL AND (NEW."price_amount", NEW."price_currency")
        IS DISTINCT FROM (OLD."price_amount", OLD."price_currency") THEN
        RAISE EXCEPTION 'a recorded price cannot change';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER message_delivery_receipts_guard
    BEFORE UPDATE ON "message_delivery_receipts"
    FOR EACH ROW EXECUTE FUNCTION message_delivery_receipts_guard();

REVOKE DELETE ON "message_delivery_receipts" FROM app_runtime;
