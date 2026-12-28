-- T-DELIVERY-015 (D-172): messages between the customer and the courier of the current assignment.

-- CreateEnum
CREATE TYPE "DeliveryMessageAuthor" AS ENUM ('CUSTOMER', 'COURIER');

-- CreateTable
CREATE TABLE "delivery_messages" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "assignment_id" UUID NOT NULL,
    "author" "DeliveryMessageAuthor" NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seen_at" TIMESTAMPTZ(3),
    "erased_at" TIMESTAMPTZ(3),

    CONSTRAINT "delivery_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "delivery_messages_assignment_id_created_at_id_idx" ON "delivery_messages"("assignment_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "delivery_messages_delivery_id_created_at_id_idx" ON "delivery_messages"("delivery_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "delivery_messages_author_id_created_at_idx" ON "delivery_messages"("author_id", "created_at");

-- AddForeignKey
ALTER TABLE "delivery_messages" ADD CONSTRAINT "delivery_messages_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_messages" ADD CONSTRAINT "delivery_messages_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "delivery_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_messages" ADD CONSTRAINT "delivery_messages_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written from here: rules Prisma cannot express.
ALTER TABLE "delivery_messages"
    ADD CONSTRAINT "delivery_messages_body_check"
        CHECK ("body" IS NULL OR ("body" = btrim("body") AND char_length("body") BETWEEN 1 AND 500)),
    ADD CONSTRAINT "delivery_messages_erased_check"
        CHECK (("body" IS NULL) = ("erased_at" IS NOT NULL));

-- The retention run looks for old text only.
CREATE INDEX "delivery_messages_text_age_idx" ON "delivery_messages" ("created_at")
    WHERE "erased_at" IS NULL;

-- What was said never changes: a message is only marked as seen once, and its text erased once.
CREATE FUNCTION "delivery_messages_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'UPDATE' THEN
        RAISE EXCEPTION 'delivery messages are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."delivery_id" IS DISTINCT FROM OLD."delivery_id"
        OR NEW."assignment_id" IS DISTINCT FROM OLD."assignment_id"
        OR NEW."author" IS DISTINCT FROM OLD."author"
        OR NEW."author_id" IS DISTINCT FROM OLD."author_id"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
        OR (NEW."body" IS DISTINCT FROM OLD."body" AND NEW."body" IS NOT NULL)
        OR (OLD."seen_at" IS NOT NULL AND NEW."seen_at" IS DISTINCT FROM OLD."seen_at")
        OR (OLD."erased_at" IS NOT NULL AND NEW."erased_at" IS DISTINCT FROM OLD."erased_at") THEN
        RAISE EXCEPTION 'a delivery message does not change' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "delivery_messages_guard" BEFORE UPDATE OR DELETE ON "delivery_messages"
    FOR EACH ROW EXECUTE FUNCTION "delivery_messages_guard"();
CREATE TRIGGER "delivery_messages_no_truncate" BEFORE TRUNCATE ON "delivery_messages"
    FOR EACH STATEMENT EXECUTE FUNCTION "delivery_messages_guard"();

REVOKE DELETE, TRUNCATE ON "delivery_messages" FROM app_runtime;
