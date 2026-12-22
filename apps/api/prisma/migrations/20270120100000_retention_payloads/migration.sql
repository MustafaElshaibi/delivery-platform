-- T-OPS-006 (D-023): notification content is erased after its period; the row's facts are kept.
-- Expand only: a nullable column without a default (no table rewrite) and a replaced trigger.

ALTER TABLE "notifications" ADD COLUMN "erased_at" TIMESTAMPTZ(3);

-- NOT VALID: applies to every new write without scanning the existing rows.
ALTER TABLE "notifications"
    ADD CONSTRAINT "notifications_erased_data_check"
        CHECK ("erased_at" IS NULL OR "data" = '{}'::jsonb) NOT VALID;

-- A notification is marked read once, or has its content erased once (retention). Nothing else.
CREATE OR REPLACE FUNCTION "notifications_only_read_at"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    erasing boolean := OLD."erased_at" IS NULL AND NEW."erased_at" IS NOT NULL;
BEGIN
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."user_id" IS DISTINCT FROM OLD."user_id"
        OR NEW."app" IS DISTINCT FROM OLD."app"
        OR NEW."type" IS DISTINCT FROM OLD."type"
        OR NEW."source_message_id" IS DISTINCT FROM OLD."source_message_id"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
        OR (OLD."read_at" IS NOT NULL AND NEW."read_at" IS DISTINCT FROM OLD."read_at") THEN
        RAISE EXCEPTION 'notifications can only be marked read, once' USING ERRCODE = 'check_violation';
    END IF;
    IF erasing THEN
        -- The floor mirrors the shortest period the policy accepts.
        IF NEW."data" <> '{}'::jsonb OR NEW."read_at" IS DISTINCT FROM OLD."read_at"
            OR OLD."created_at" > now() - interval '7 days' THEN
            RAISE EXCEPTION 'notification content can only be erased, after at least 7 days'
                USING ERRCODE = 'check_violation';
        END IF;
    ELSIF NEW."data" IS DISTINCT FROM OLD."data"
        OR NEW."erased_at" IS DISTINCT FROM OLD."erased_at" THEN
        RAISE EXCEPTION 'notifications can only be marked read, once' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

-- Legal holds for rows that belong to an account but to no country or market (notifications,
-- verification messages, audit rows): any country or market hold on the category keeps them all,
-- since nothing says they are outside it (the conservative reading).
CREATE FUNCTION "retention_hold_active_unplaced"(p_category text, p_user uuid)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT retention_hold_active(p_category, NULL, NULL, p_user)
        OR EXISTS (SELECT 1 FROM retention_holds h
                    WHERE h.released_at IS NULL AND h.scope IN ('COUNTRY', 'MARKET')
                      AND (h.category IS NULL OR h.category = p_category))
$$;
