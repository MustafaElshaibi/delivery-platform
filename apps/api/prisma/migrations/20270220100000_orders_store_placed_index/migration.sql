-- The sales figures of a branch read its orders by the time they were placed (T-MERCHANT-011).
CREATE INDEX "orders_store_id_placed_at_idx" ON "orders"("store_id", "placed_at");
