-- Hand-written guards Prisma cannot express (ADR-0025).
-- The unique index above allows several rows with a NULL country; this closes that gap.
CREATE UNIQUE INDEX "message_routes_default_key" ON "message_routes"("provider_id", "channel") WHERE "country" IS NULL;

ALTER TABLE "message_routes"
    ADD CONSTRAINT "message_routes_country_check" CHECK ("country" ~ '^[A-Z]{2}$'),
    ADD CONSTRAINT "message_routes_priority_check" CHECK ("priority" >= 0);

ALTER TABLE "message_delivery_attempts"
    ADD CONSTRAINT "message_delivery_attempts_latency_check" CHECK ("latency_ms" >= 0);

-- Attempts are history: the runtime role may add them, never rewrite them.
REVOKE UPDATE ON "message_delivery_attempts" FROM app_runtime;
