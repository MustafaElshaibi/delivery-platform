-- CreateTable
CREATE TABLE "addresses" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "courier_notes" TEXT,
    "contact_name" TEXT,
    "contact_phone" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "addresses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "addresses_user_id_idx" ON "addresses"("user_id");

-- AddForeignKey
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Hand-written SQL (T-USER-001) ──────────────────────────────────────────

ALTER TABLE "addresses"
    ADD CONSTRAINT "addresses_latitude_check" CHECK ("latitude" BETWEEN -90 AND 90),
    ADD CONSTRAINT "addresses_longitude_check" CHECK ("longitude" BETWEEN -180 AND 180),
    ADD CONSTRAINT "addresses_label_check" CHECK (length(btrim("label")) BETWEEN 1 AND 40),
    ADD CONSTRAINT "addresses_details_check" CHECK (length(btrim("details")) BETWEEN 5 AND 500),
    ADD CONSTRAINT "addresses_contact_phone_e164_check"
        CHECK ("contact_phone" IS NULL OR "contact_phone" ~ '^\+[1-9][0-9]{6,14}$'),
    -- A deleted address can never remain the default.
    ADD CONSTRAINT "addresses_deleted_not_default_check"
        CHECK ("deleted_at" IS NULL OR "is_default" = false);

-- At most one default among a customer's live addresses (concurrent "set default" is safe).
CREATE UNIQUE INDEX "addresses_one_default_per_user"
    ON "addresses" ("user_id") WHERE "is_default" AND "deleted_at" IS NULL;

-- Listing a customer's live addresses.
CREATE INDEX "addresses_live_by_user_idx"
    ON "addresses" ("user_id", "created_at") WHERE "deleted_at" IS NULL;
