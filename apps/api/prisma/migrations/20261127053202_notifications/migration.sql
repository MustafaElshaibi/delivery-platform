-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "app" "ClientType" NOT NULL,
    "type" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "source_message_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notifications_user_id_app_created_at_id_idx" ON "notifications"("user_id", "app", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "notifications_source_message_id_user_id_app_type_key" ON "notifications"("source_message_id", "user_id", "app", "type");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-NOTIFY-001) ─────────────────────────────────────────────
ALTER TABLE "notifications"
    ADD CONSTRAINT "notifications_type_check" CHECK ("type" ~ '^[A-Z][A-Z0-9_]{2,63}$'),
    -- Minimal ids and statuses only: an object, and small.
    ADD CONSTRAINT "notifications_data_check"
        CHECK (jsonb_typeof("data") = 'object' AND pg_column_size("data") <= 2048),
    ADD CONSTRAINT "notifications_read_at_check"
        CHECK ("read_at" IS NULL OR "read_at" >= "created_at");

-- Unread counts and "mark all read" touch only unread rows.
CREATE INDEX "notifications_unread_idx" ON "notifications"("user_id", "app")
    WHERE "read_at" IS NULL;

-- A notification's content never changes; it can only be marked read, once.
CREATE FUNCTION "notifications_only_read_at"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."user_id" IS DISTINCT FROM OLD."user_id"
        OR NEW."app" IS DISTINCT FROM OLD."app"
        OR NEW."type" IS DISTINCT FROM OLD."type"
        OR NEW."data" IS DISTINCT FROM OLD."data"
        OR NEW."source_message_id" IS DISTINCT FROM OLD."source_message_id"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
        OR (OLD."read_at" IS NOT NULL AND NEW."read_at" IS DISTINCT FROM OLD."read_at") THEN
        RAISE EXCEPTION 'notifications can only be marked read, once' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "notifications_only_read_at" BEFORE UPDATE ON "notifications"
    FOR EACH ROW EXECUTE FUNCTION "notifications_only_read_at"();
-- Retention (deleting old rows) will be a worker job; the runtime role never truncates.
REVOKE TRUNCATE ON "notifications" FROM app_runtime;
