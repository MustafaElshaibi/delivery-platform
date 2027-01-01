-- D-175: the arrival time shown to the customer, as minutes counted from the store's acceptance.
-- Kept on the quote and copied to its order, so a later policy or branch change never moves it.
-- Null: quotes and orders from before, orders for a later time, or the estimate is switched off.
ALTER TABLE "price_quotes" ADD COLUMN "arrival_from_minutes" INTEGER,
                           ADD COLUMN "arrival_to_minutes" INTEGER;
ALTER TABLE "orders" ADD COLUMN "arrival_from_minutes" INTEGER,
                     ADD COLUMN "arrival_to_minutes" INTEGER;

ALTER TABLE "price_quotes" ADD CONSTRAINT "price_quotes_arrival_range" CHECK (
  (arrival_from_minutes IS NULL AND arrival_to_minutes IS NULL)
  OR (arrival_from_minutes IS NOT NULL AND arrival_to_minutes IS NOT NULL AND window_start IS NULL
      AND arrival_from_minutes >= 0 AND arrival_to_minutes > arrival_from_minutes)
);
ALTER TABLE "orders" ADD CONSTRAINT "orders_arrival_range" CHECK (
  (arrival_from_minutes IS NULL AND arrival_to_minutes IS NULL)
  OR (arrival_from_minutes IS NOT NULL AND arrival_to_minutes IS NOT NULL AND window_start IS NULL
      AND arrival_from_minutes >= 0 AND arrival_to_minutes > arrival_from_minutes)
);
