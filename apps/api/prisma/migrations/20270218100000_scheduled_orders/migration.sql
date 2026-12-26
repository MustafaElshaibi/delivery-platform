-- Orders for a later time (T-ORDER-011 step 2; rules D-100 to D-116).
-- Everything here is empty or false for existing rows: orders for now do not change.

-- D-102: the owner allows a kind of store per market; the store then switches itself on.
ALTER TABLE "store_type_markets"
    ADD COLUMN "later_orders_allowed" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "stores"
    ADD COLUMN "later_orders_enabled" BOOLEAN NOT NULL DEFAULT false,
    -- D-100: a store may require more notice than the market, up to 24 hours.
    ADD COLUMN "later_orders_min_notice_minutes" INTEGER,
    -- D-107: null means the market's default.
    ADD COLUMN "later_orders_per_window" INTEGER,
    ADD CONSTRAINT "stores_later_orders_notice_check"
        CHECK ("later_orders_min_notice_minutes" BETWEEN 1 AND 1440),
    ADD CONSTRAINT "stores_later_orders_per_window_check"
        CHECK ("later_orders_per_window" BETWEEN 1 AND 500);

-- The window is part of the immutable snapshot. window_time_zone is the store city's zone at
-- ordering, so the times on the order read the same afterwards.
ALTER TABLE "price_quotes"
    ADD COLUMN "window_start" TIMESTAMPTZ(3),
    ADD COLUMN "window_end" TIMESTAMPTZ(3),
    ADD COLUMN "window_time_zone" TEXT,
    ADD CONSTRAINT "price_quotes_window_check" CHECK (
        num_nulls("window_start", "window_end", "window_time_zone") IN (0, 3)
        AND ("window_start" IS NULL OR "window_start" < "window_end"));

ALTER TABLE "orders"
    ADD COLUMN "window_start" TIMESTAMPTZ(3),
    ADD COLUMN "window_end" TIMESTAMPTZ(3),
    ADD COLUMN "window_time_zone" TEXT,
    -- D-110: the travel time allowed for, fixed at ordering.
    ADD COLUMN "travel_allowance_minutes" INTEGER,
    -- D-109: until then the customer may cancel and the store may not start preparing.
    ADD COLUMN "cancellation_deadline" TIMESTAMPTZ(3),
    ADD CONSTRAINT "orders_window_check" CHECK (
        num_nulls("window_start", "window_end", "window_time_zone",
                  "travel_allowance_minutes", "cancellation_deadline") IN (0, 5)
        AND ("window_start" IS NULL
             OR ("window_start" < "window_end"
                 AND "cancellation_deadline" <= "window_start"
                 AND "travel_allowance_minutes" >= 0)));

-- Capacity of a window, the store's upcoming list and the staff list.
CREATE INDEX "orders_store_window_idx" ON "orders" ("store_id", "window_start")
    WHERE "window_start" IS NOT NULL;
CREATE INDEX "orders_status_window_idx" ON "orders" ("status", "window_start")
    WHERE "window_start" IS NOT NULL;

-- D-109: the customer may cancel an accepted later order, which also closes its delivery.
ALTER TYPE "DeliveryActorType" ADD VALUE 'CUSTOMER';

-- The same guard as before (20261125174644), with one more rule: a later order is not started
-- while the customer can still cancel for free. The new snapshot columns are immutable because
-- they are not in the mutable list.
CREATE OR REPLACE FUNCTION "orders_guard"() RETURNS trigger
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
        IF OLD."status" = 'ACCEPTED' AND NEW."status" = 'PREPARING'
           AND OLD."cancellation_deadline" IS NOT NULL
           AND now() < OLD."cancellation_deadline" THEN
            RAISE EXCEPTION 'too early to prepare a later order' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'order version must increase by one' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
