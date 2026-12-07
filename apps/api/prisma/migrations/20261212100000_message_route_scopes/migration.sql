-- T-NOTIFY-007: chains by mobile operator and by market, besides country and default (ADR-0026).
CREATE TABLE "message_operators" (
    "id" UUID NOT NULL,
    "country" CHAR(2) NOT NULL,
    "code" TEXT NOT NULL,
    "prefixes" TEXT[] NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "message_operators_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "message_operators_country_code_key" ON "message_operators"("country", "code");
ALTER TABLE "message_operators"
    ADD CONSTRAINT "message_operators_country_check" CHECK ("country" ~ '^[A-Z]{2}$'),
    ADD CONSTRAINT "message_operators_prefixes_check" CHECK (cardinality("prefixes") > 0);

ALTER TABLE "message_routes" ADD COLUMN "market_id" UUID, ADD COLUMN "operator_id" UUID;
ALTER TABLE "message_routes"
    ADD CONSTRAINT "message_routes_market_id_fkey" FOREIGN KEY ("market_id")
        REFERENCES "markets"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "message_routes_operator_id_fkey" FOREIGN KEY ("operator_id")
        REFERENCES "message_operators"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    -- A chain belongs to one scope, and email has only a default chain.
    ADD CONSTRAINT "message_routes_scope_check"
        CHECK (num_nonnulls("country", "market_id", "operator_id") <= 1),
    ADD CONSTRAINT "message_routes_sms_scope_check"
        CHECK ("channel" = 'SMS' OR num_nonnulls("country", "market_id", "operator_id") = 0);

-- One row per provider and chain; replaces the two earlier indexes.
DROP INDEX "message_routes_provider_id_channel_country_key";
DROP INDEX "message_routes_default_key";
CREATE UNIQUE INDEX "message_routes_scope_key"
    ON "message_routes"("provider_id", "channel", "country", "market_id", "operator_id") NULLS NOT DISTINCT;
