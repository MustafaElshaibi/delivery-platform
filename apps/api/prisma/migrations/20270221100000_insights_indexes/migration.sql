-- Staff read a market's orders and deliveries of a period (T-WEB-020).
CREATE INDEX "orders_market_id_placed_at_idx" ON "orders"("market_id", "placed_at");
CREATE INDEX "deliveries_market_id_created_at_idx" ON "deliveries"("market_id", "created_at");
