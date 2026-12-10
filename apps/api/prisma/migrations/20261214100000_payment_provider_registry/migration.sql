CREATE TABLE "payment_provider_configs" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "provider_key" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "encrypted_credentials" TEXT,
    "health_status" TEXT NOT NULL DEFAULT 'UNTESTED',
    "last_test_at" TIMESTAMPTZ(3),
    "webhook_status" TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
    "reconciliation_status" TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_provider_configs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_provider_mode_check" CHECK ("mode" IN ('SANDBOX', 'PRODUCTION')),
    CONSTRAINT "payment_provider_fake_check" CHECK ("provider_key" <> 'fake-sandbox' OR "mode" = 'SANDBOX'),
    CONSTRAINT "payment_provider_health_check" CHECK ("health_status" IN ('UNTESTED', 'HEALTHY', 'FAILING')),
    CONSTRAINT "payment_provider_webhook_check" CHECK ("webhook_status" IN ('NOT_CONFIGURED', 'PENDING', 'HEALTHY', 'FAILING')),
    CONSTRAINT "payment_provider_reconciliation_check" CHECK ("reconciliation_status" IN ('NOT_CONFIGURED', 'PENDING', 'HEALTHY', 'FAILING'))
);
CREATE UNIQUE INDEX "payment_provider_configs_provider_key_mode_key" ON "payment_provider_configs"("provider_key", "mode");

CREATE TABLE "payment_provider_routes" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "provider_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "country" CHAR(2),
    "market_id" UUID,
    "currency" CHAR(3),
    "priority" INTEGER NOT NULL,
    CONSTRAINT "payment_provider_routes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_provider_priority_check" CHECK ("priority" >= 0),
    CONSTRAINT "payment_provider_method_check" CHECK ("method" ~ '^[A-Z][A-Z_]{1,31}$' AND "method" <> 'CASH'),
    CONSTRAINT "payment_provider_country_check" CHECK ("country" IS NULL OR "country" ~ '^[A-Z]{2}$'),
    CONSTRAINT "payment_provider_currency_check" CHECK ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "payment_provider_routes_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "payment_provider_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "payment_provider_routes_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "payment_provider_routes_method_country_market_id_currency_priority_idx" ON "payment_provider_routes"("method", "country", "market_id", "currency", "priority");
CREATE UNIQUE INDEX "payment_provider_route_scope_priority_key" ON "payment_provider_routes" ("method", COALESCE("country", ''), COALESCE("market_id"::text, ''), COALESCE("currency", ''), "priority");
CREATE UNIQUE INDEX "payment_provider_route_scope_provider_key" ON "payment_provider_routes" ("method", COALESCE("country", ''), COALESCE("market_id"::text, ''), COALESCE("currency", ''), "provider_id");
