-- T-NOTIFY-003 (ADR-0039): push device tokens and the outcome of each push.

CREATE TYPE "DevicePlatform" AS ENUM ('ANDROID', 'IOS', 'WEB');
CREATE TYPE "PushDeliveryStatus" AS ENUM ('SENT', 'SKIPPED', 'FAILED', 'TOKEN_REVOKED');

CREATE TABLE "device_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "app" "ClientType" NOT NULL,
    "platform" "DevicePlatform" NOT NULL,
    "token" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'ar',
    "session_id" UUID,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "device_tokens_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "device_tokens_token_length" CHECK (char_length("token") BETWEEN 20 AND 4096),
    CONSTRAINT "device_tokens_revoked_pair" CHECK (("revoked_at" IS NULL) = ("revoked_reason" IS NULL))
);

CREATE TABLE "push_deliveries" (
    "id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "device_token_id" UUID NOT NULL,
    "status" "PushDeliveryStatus" NOT NULL,
    "error_code" TEXT,
    "provider_message_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "push_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "device_tokens_token_key" ON "device_tokens"("token");
CREATE INDEX "device_tokens_user_id_app_revoked_at_idx" ON "device_tokens"("user_id", "app", "revoked_at");
CREATE INDEX "device_tokens_session_id_idx" ON "device_tokens"("session_id");
CREATE UNIQUE INDEX "push_deliveries_notification_id_device_token_id_key" ON "push_deliveries"("notification_id", "device_token_id");

ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_device_token_id_fkey" FOREIGN KEY ("device_token_id") REFERENCES "device_tokens"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
