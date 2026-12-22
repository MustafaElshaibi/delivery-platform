-- T-DELIVERY-012 (D-011): courier-specific addition rates (four eyes) and the addition rates
-- shown with an offer, fixed at acceptance.

-- AlterTable
ALTER TABLE "courier_addition_rules" ADD COLUMN "status" "CourierAdditionStatus" NOT NULL DEFAULT 'APPROVED',
    ADD COLUMN "reason" TEXT,
    ADD COLUMN "decided_by" UUID,
    ADD COLUMN "decided_at" TIMESTAMPTZ(3),
    ADD COLUMN "decision_note" TEXT;

-- AlterTable
ALTER TABLE "delivery_offers" ADD COLUMN "addition_terms_at" TIMESTAMPTZ(3),
    ADD COLUMN "waiting_rule_id" UUID,
    ADD COLUMN "failed_delivery_rule_id" UUID,
    ADD COLUMN "return_trip_rule_id" UUID;

-- AlterTable
ALTER TABLE "delivery_assignments" ADD COLUMN "addition_terms_at" TIMESTAMPTZ(3),
    ADD COLUMN "waiting_rule_id" UUID,
    ADD COLUMN "failed_delivery_rule_id" UUID,
    ADD COLUMN "return_trip_rule_id" UUID;

-- AddForeignKey
ALTER TABLE "delivery_offers" ADD CONSTRAINT "delivery_offers_waiting_rule_id_fkey" FOREIGN KEY ("waiting_rule_id") REFERENCES "courier_addition_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_offers" ADD CONSTRAINT "delivery_offers_failed_delivery_rule_id_fkey" FOREIGN KEY ("failed_delivery_rule_id") REFERENCES "courier_addition_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_offers" ADD CONSTRAINT "delivery_offers_return_trip_rule_id_fkey" FOREIGN KEY ("return_trip_rule_id") REFERENCES "courier_addition_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_assignments" ADD CONSTRAINT "delivery_assignments_waiting_rule_id_fkey" FOREIGN KEY ("waiting_rule_id") REFERENCES "courier_addition_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_assignments" ADD CONSTRAINT "delivery_assignments_failed_delivery_rule_id_fkey" FOREIGN KEY ("failed_delivery_rule_id") REFERENCES "courier_addition_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_assignments" ADD CONSTRAINT "delivery_assignments_return_trip_rule_id_fkey" FOREIGN KEY ("return_trip_rule_id") REFERENCES "courier_addition_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written ─────────────────────────────────────────────────────────────

-- The per-delivery pay rules have no courier scope.
ALTER TABLE "courier_payout_rules"
    ADD CONSTRAINT "courier_payout_rules_no_courier_scope_check" CHECK ("scope" <> 'COURIER');

-- A rate for one courier needs a reason and a second person; other rates are approved at creation.
ALTER TABLE "courier_addition_rules"
    ADD CONSTRAINT "courier_addition_rules_reason_check"
        CHECK ("reason" IS NULL OR length(btrim("reason")) BETWEEN 3 AND 500),
    ADD CONSTRAINT "courier_addition_rules_decision_note_check"
        CHECK ("decision_note" IS NULL OR length("decision_note") <= 500),
    ADD CONSTRAINT "courier_addition_rules_approval_check" CHECK (
        ("scope" <> 'COURIER' AND "status" = 'APPROVED'
            AND "decided_by" IS NULL AND "decided_at" IS NULL AND "decision_note" IS NULL)
        OR ("scope" = 'COURIER' AND "reason" IS NOT NULL AND "created_by" IS NOT NULL
            AND (("status" = 'PROPOSED' AND "decided_by" IS NULL AND "decided_at" IS NULL
                    AND "decision_note" IS NULL)
                OR ("status" <> 'PROPOSED' AND "decided_by" IS NOT NULL
                    AND "decided_at" IS NOT NULL AND "decided_by" <> "created_by"))));

-- Values never change. Two things may: valid_until, once, on an approved rate; and the decision on
-- a proposed courier rate, which may also move its start forward to the moment of approval.
CREATE FUNCTION "courier_addition_rule_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD."status" = 'APPROVED' AND OLD."valid_until" IS NULL AND NEW."valid_until" IS NOT NULL
           AND (to_jsonb(NEW) - 'valid_until') = (to_jsonb(OLD) - 'valid_until') THEN
            RETURN NEW;
        END IF;
        IF OLD."status" = 'PROPOSED' AND NEW."status" <> 'PROPOSED'
           AND NEW."valid_from" >= OLD."valid_from"
           AND (to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note', 'valid_from'])
             = (to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note', 'valid_from']) THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'courier addition rates are immutable; add a new version (% on %)', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER "courier_addition_rules_immutable" ON "courier_addition_rules";
CREATE TRIGGER "courier_addition_rules_immutable" BEFORE UPDATE OR DELETE ON "courier_addition_rules"
    FOR EACH ROW EXECUTE FUNCTION "courier_addition_rule_immutable"();

-- The snapshot: rate ids only exist once the terms were taken, never on a merchant's own leg.
-- addition_terms_at is NULL on rows from before this migration: those keep the earlier behaviour
-- (the rate in force when the pay is earned).
ALTER TABLE "delivery_offers"
    ADD CONSTRAINT "delivery_offers_addition_terms_check" CHECK (
        ("addition_terms_at" IS NOT NULL OR ("waiting_rule_id" IS NULL
            AND "failed_delivery_rule_id" IS NULL AND "return_trip_rule_id" IS NULL))
        AND ("leg" <> 'STORE' OR ("waiting_rule_id" IS NULL
            AND "failed_delivery_rule_id" IS NULL AND "return_trip_rule_id" IS NULL)));
ALTER TABLE "delivery_assignments"
    ADD CONSTRAINT "delivery_assignments_addition_terms_check" CHECK (
        ("addition_terms_at" IS NOT NULL OR ("waiting_rule_id" IS NULL
            AND "failed_delivery_rule_id" IS NULL AND "return_trip_rule_id" IS NULL))
        AND ("leg" <> 'STORE' OR ("waiting_rule_id" IS NULL
            AND "failed_delivery_rule_id" IS NULL AND "return_trip_rule_id" IS NULL)));

-- A snapshot holds only approved rates of the right kind, and another courier's rate never.
CREATE FUNCTION "addition_terms_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (NEW."addition_terms_at", NEW."waiting_rule_id", NEW."failed_delivery_rule_id",
            NEW."return_trip_rule_id")
           IS DISTINCT FROM
           (OLD."addition_terms_at", OLD."waiting_rule_id", OLD."failed_delivery_rule_id",
            OLD."return_trip_rule_id") THEN
            RAISE EXCEPTION 'courier addition terms are fixed once offered or assigned (% on %)', TG_OP, TG_TABLE_NAME
                USING ERRCODE = 'insufficient_privilege';
        END IF;
        RETURN NEW;
    END IF;
    IF EXISTS (
        SELECT 1 FROM (VALUES (NEW."waiting_rule_id", 'WAITING_TIME'),
                              (NEW."failed_delivery_rule_id", 'FAILED_DELIVERY'),
                              (NEW."return_trip_rule_id", 'RETURN_TRIP')) AS t(rule_id, kind)
         WHERE t.rule_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "courier_addition_rules" r
             WHERE r."id" = t.rule_id AND r."kind"::text = t.kind AND r."status" = 'APPROVED'
               AND (r."scope" <> 'COURIER' OR r."scope_id" = NEW."courier_id"))) THEN
        RAISE EXCEPTION 'these courier addition terms do not apply to this courier' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "delivery_offers_addition_terms" BEFORE INSERT OR UPDATE ON "delivery_offers"
    FOR EACH ROW EXECUTE FUNCTION "addition_terms_guard"();
CREATE TRIGGER "delivery_assignments_addition_terms" BEFORE INSERT OR UPDATE ON "delivery_assignments"
    FOR EACH ROW EXECUTE FUNCTION "addition_terms_guard"();
