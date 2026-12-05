-- CreateEnum
CREATE TYPE "DeliveryOutcome" AS ENUM ('ACCEPTED', 'REJECTED', 'RETRYABLE', 'UNKNOWN');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ChallengeSendStatus" ADD VALUE 'UNKNOWN';
ALTER TYPE "ChallengeSendStatus" ADD VALUE 'FAILED';

-- CreateTable
CREATE TABLE "message_providers" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "encrypted_credentials" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_routes" (
    "id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "channel" "ChallengeChannel" NOT NULL,
    "country" CHAR(2),
    "priority" INTEGER NOT NULL,

    CONSTRAINT "message_routes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_delivery_attempts" (
    "id" UUID NOT NULL,
    "reference_id" UUID NOT NULL,
    "channel" "ChallengeChannel" NOT NULL,
    "provider_code" TEXT NOT NULL,
    "adapter" TEXT NOT NULL,
    "outcome" "DeliveryOutcome" NOT NULL,
    "error_class" TEXT,
    "latency_ms" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_delivery_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "message_providers_code_key" ON "message_providers"("code");

-- CreateIndex
CREATE UNIQUE INDEX "message_routes_provider_id_channel_country_key" ON "message_routes"("provider_id", "channel", "country");

-- CreateIndex
CREATE INDEX "message_delivery_attempts_reference_id_idx" ON "message_delivery_attempts"("reference_id");

-- CreateIndex
CREATE INDEX "message_delivery_attempts_provider_code_created_at_idx" ON "message_delivery_attempts"("provider_code", "created_at");

-- AddForeignKey
ALTER TABLE "message_routes" ADD CONSTRAINT "message_routes_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "message_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
