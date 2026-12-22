-- Customer reviews of delivered orders (T-REVIEW-001, ADR-0042). One review per order; earlier
-- versions are append-only; a review is never deleted (retention is undecided, D-023). A review
-- changes no order, payment, pay, ranking or dispatch.

-- CreateTable
CREATE TABLE "reviews" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "courier_id" UUID,
    "store_rating" SMALLINT NOT NULL,
    "courier_rating" SMALLINT,
    "comment" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "editable_until" TIMESTAMPTZ(3) NOT NULL,
    "hidden_at" TIMESTAMPTZ(3),
    "hidden_by" UUID,
    "hidden_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_revisions" (
    "id" UUID NOT NULL,
    "review_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "store_rating" SMALLINT NOT NULL,
    "courier_rating" SMALLINT,
    "comment" TEXT,
    "written_at" TIMESTAMPTZ(3) NOT NULL,
    "replaced_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_rating_aggregates" (
    "store_id" UUID NOT NULL,
    "rating_sum" BIGINT NOT NULL,
    "rating_count" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_rating_aggregates_pkey" PRIMARY KEY ("store_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "reviews_order_id_key" ON "reviews"("order_id");

-- CreateIndex
CREATE INDEX "reviews_store_id_id_idx" ON "reviews"("store_id", "id" DESC);

-- CreateIndex
CREATE INDEX "reviews_market_id_id_idx" ON "reviews"("market_id", "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "review_revisions_review_id_revision_key" ON "review_revisions"("review_id", "revision");

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "courier_profiles"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_hidden_by_fkey" FOREIGN KEY ("hidden_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_revisions" ADD CONSTRAINT "review_revisions_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "reviews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_rating_aggregates" ADD CONSTRAINT "store_rating_aggregates_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-REVIEW-001) ──────────────────────────────────────────────
ALTER TABLE "reviews"
    ADD CONSTRAINT "reviews_store_rating_check" CHECK ("store_rating" BETWEEN 1 AND 5),
    ADD CONSTRAINT "reviews_courier_rating_check" CHECK (
        "courier_rating" IS NULL
        OR ("courier_rating" BETWEEN 1 AND 5 AND "courier_id" IS NOT NULL)),
    -- Plain text: no control characters but the line feed.
    ADD CONSTRAINT "reviews_comment_check" CHECK (
        "comment" IS NULL
        OR (char_length("comment") BETWEEN 1 AND 1000
            AND btrim("comment", E' \n') <> ''
            AND "comment" !~ '[\u0001-\u0009\u000B-\u001F\u007F-\u009F]')),
    ADD CONSTRAINT "reviews_revision_check" CHECK ("revision" >= 1),
    ADD CONSTRAINT "reviews_edit_window_check" CHECK ("editable_until" >= "created_at"),
    ADD CONSTRAINT "reviews_hidden_check" CHECK (
        ("hidden_at" IS NULL) = ("hidden_by" IS NULL)
        AND ("hidden_at" IS NULL) = ("hidden_reason" IS NULL)),
    ADD CONSTRAINT "reviews_hidden_reason_check" CHECK (
        "hidden_reason" IS NULL OR char_length("hidden_reason") BETWEEN 3 AND 500);

ALTER TABLE "store_rating_aggregates"
    ADD CONSTRAINT "store_rating_aggregates_count_check" CHECK ("rating_count" >= 0),
    ADD CONSTRAINT "store_rating_aggregates_sum_check" CHECK (
        "rating_sum" BETWEEN "rating_count" AND 5 * "rating_count"::BIGINT);

-- ── Guards. Triggers fire for every role, the table owner included. ─────────
CREATE FUNCTION "reviews_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'reviews are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."order_id" IS DISTINCT FROM OLD."order_id"
        OR NEW."customer_id" IS DISTINCT FROM OLD."customer_id"
        OR NEW."store_id" IS DISTINCT FROM OLD."store_id"
        OR NEW."market_id" IS DISTINCT FROM OLD."market_id"
        OR NEW."courier_id" IS DISTINCT FROM OLD."courier_id"
        OR NEW."editable_until" IS DISTINCT FROM OLD."editable_until"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
        RAISE EXCEPTION 'the facts of a review never change' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."store_rating" IS DISTINCT FROM OLD."store_rating"
        OR NEW."courier_rating" IS DISTINCT FROM OLD."courier_rating"
        OR NEW."comment" IS DISTINCT FROM OLD."comment"
        OR NEW."revision" IS DISTINCT FROM OLD."revision" THEN
        -- An edit: the next revision, inside the edit window, not of a hidden review, and only
        -- after the version it replaces was written to the history.
        IF NEW."revision" <> OLD."revision" + 1
            OR OLD."hidden_at" IS NOT NULL
            OR NEW."hidden_at" IS NOT NULL
            OR now() >= OLD."editable_until"
            OR NOT EXISTS (
                SELECT 1 FROM "review_revisions" r
                WHERE r."review_id" = OLD."id"
                  AND r."revision" = OLD."revision"
                  AND r."store_rating" = OLD."store_rating"
                  AND r."courier_rating" IS NOT DISTINCT FROM OLD."courier_rating"
                  AND r."comment" IS NOT DISTINCT FROM OLD."comment") THEN
            RAISE EXCEPTION 'this review cannot be edited like that' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "reviews_guard" BEFORE UPDATE OR DELETE ON "reviews"
    FOR EACH ROW EXECUTE FUNCTION "reviews_guard"();

CREATE FUNCTION "review_records_append_only"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only (% not allowed)', TG_TABLE_NAME, TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "reviews_no_truncate" BEFORE TRUNCATE ON "reviews"
    FOR EACH STATEMENT EXECUTE FUNCTION "review_records_append_only"();
CREATE TRIGGER "review_revisions_append_only" BEFORE UPDATE OR DELETE ON "review_revisions"
    FOR EACH ROW EXECUTE FUNCTION "review_records_append_only"();
CREATE TRIGGER "review_revisions_no_truncate" BEFORE TRUNCATE ON "review_revisions"
    FOR EACH STATEMENT EXECUTE FUNCTION "review_records_append_only"();

REVOKE DELETE, TRUNCATE ON "reviews" FROM app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON "review_revisions" FROM app_runtime;
