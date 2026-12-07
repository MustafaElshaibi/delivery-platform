-- Admin directories (T-WEB-006, ADR-0030): substring/suffix search on account names, phones and
-- emails, and the filter paths. pg_trgm is a trusted PostgreSQL extension (no superuser needed).
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions;

-- CreateIndex
CREATE INDEX "addresses_market_id_user_id_idx" ON "addresses"("market_id", "user_id");

-- CreateIndex
CREATE INDEX "deliveries_courier_id_id_idx" ON "deliveries"("courier_id", "id");

-- CreateIndex
CREATE INDEX "orders_market_id_customer_id_idx" ON "orders"("market_id", "customer_id");

-- CreateIndex
CREATE INDEX "user_roles_role_user_id_idx" ON "user_roles"("role", "user_id");

-- CreateIndex
CREATE INDEX "users_display_name_trgm_idx" ON "users" USING GIN ("display_name" extensions.gin_trgm_ops);
-- CreateIndex
CREATE INDEX "users_phone_trgm_idx" ON "users" USING GIN ("phone" extensions.gin_trgm_ops);
-- CreateIndex
CREATE INDEX "users_email_trgm_idx" ON "users" USING GIN ("email" extensions.gin_trgm_ops);
