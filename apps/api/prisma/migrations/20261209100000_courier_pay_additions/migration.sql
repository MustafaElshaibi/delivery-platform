-- CreateEnum
CREATE TYPE "CourierAdditionKind" AS ENUM ('WAITING_TIME', 'FAILED_DELIVERY', 'RETURN_TRIP', 'BONUS', 'ADJUSTMENT');


-- CreateEnum
CREATE TYPE "CourierAdditionStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "courier_addition_rules" (
    "id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "kind" "CourierAdditionKind" NOT NULL,
    "scope" "PayoutScope" NOT NULL,
    "scope_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "fixed_minor" BIGINT,
    "per_minute_minor" BIGINT,
    "grace_minutes" INTEGER,
    "cap_minor" BIGINT,
    "valid_from" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_until" TIMESTAMPTZ(3),
    "fixture" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_addition_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courier_pay_additions" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "assignment_id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "kind" "CourierAdditionKind" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "rule_id" UUID,
    "rule_version" INTEGER,
    "details" JSONB,
    "reason" TEXT,
    "status" "CourierAdditionStatus" NOT NULL DEFAULT 'APPROVED',
    "proposed_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,

    CONSTRAINT "courier_pay_additions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courier_addition_rules_market_id_idx" ON "courier_addition_rules"("market_id");

-- CreateIndex
CREATE UNIQUE INDEX "courier_addition_rules_kind_scope_scope_id_version_key" ON "courier_addition_rules"("kind", "scope", "scope_id", "version");

-- CreateIndex
CREATE INDEX "courier_pay_additions_courier_id_created_at_idx" ON "courier_pay_additions"("courier_id", "created_at");

-- CreateIndex
CREATE INDEX "courier_pay_additions_delivery_id_idx" ON "courier_pay_additions"("delivery_id");

-- CreateIndex
CREATE INDEX "courier_pay_additions_status_created_at_idx" ON "courier_pay_additions"("status", "created_at");

-- AddForeignKey
ALTER TABLE "courier_addition_rules" ADD CONSTRAINT "courier_addition_rules_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_pay_additions" ADD CONSTRAINT "courier_pay_additions_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_pay_additions" ADD CONSTRAINT "courier_pay_additions_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "delivery_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_pay_additions" ADD CONSTRAINT "courier_pay_additions_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "courier_profiles"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_pay_additions" ADD CONSTRAINT "courier_pay_additions_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "courier_addition_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-DELIVERY-012, D-011) ─────────────────────────────────────

-- Rates: waiting time is per minute after a grace period; the others are a fixed amount.
ALTER TABLE "courier_addition_rules"
    ADD CONSTRAINT "courier_addition_rules_version_check" CHECK ("version" >= 1),
    ADD CONSTRAINT "courier_addition_rules_kind_check"
        CHECK ("kind" IN ('WAITING_TIME', 'FAILED_DELIVERY', 'RETURN_TRIP')),
    ADD CONSTRAINT "courier_addition_rules_amounts_check" CHECK (
        ("kind" = 'WAITING_TIME'
            AND "fixed_minor" IS NULL
            AND "per_minute_minor" > 0 AND "per_minute_minor" <= 1000000000000000
            AND "grace_minutes" BETWEEN 0 AND 1440
            AND ("cap_minor" IS NULL OR ("cap_minor" > 0 AND "cap_minor" <= 1000000000000000)))
        OR ("kind" <> 'WAITING_TIME'
            AND "fixed_minor" > 0 AND "fixed_minor" <= 1000000000000000
            AND "per_minute_minor" IS NULL AND "grace_minutes" IS NULL AND "cap_minor" IS NULL)),
    ADD CONSTRAINT "courier_addition_rules_window_check"
        CHECK ("valid_until" IS NULL OR "valid_until" > "valid_from"),
    ADD CONSTRAINT "courier_addition_rules_market_scope_check"
        CHECK ("scope" <> 'MARKET' OR "scope_id" = "market_id"),
    ADD CONSTRAINT "courier_addition_rules_note_check"
        CHECK ("note" IS NULL OR length("note") <= 500);

-- A rate never changes once created (additions reference the version): a change is a new
-- version; only valid_until may be set once. Same trigger function as pricing rules.
CREATE TRIGGER "courier_addition_rules_immutable" BEFORE UPDATE OR DELETE ON "courier_addition_rules"
    FOR EACH ROW EXECUTE FUNCTION "pricing_rule_immutable"();
CREATE TRIGGER "courier_addition_rules_no_truncate" BEFORE TRUNCATE ON "courier_addition_rules"
    FOR EACH STATEMENT EXECUTE FUNCTION "pricing_rule_immutable"();
REVOKE DELETE, TRUNCATE ON "courier_addition_rules" FROM app_runtime;

-- Additions: calculated rows (from a rule) are approved at creation and need no proposer;
-- manual rows (BONUS, ADJUSTMENT) carry a reason and are decided by someone other than the proposer.
ALTER TABLE "courier_pay_additions"
    ADD CONSTRAINT "courier_pay_additions_amount_check"
        CHECK ("amount_minor" > 0 AND "amount_minor" <= 1000000000000000),
    ADD CONSTRAINT "courier_pay_additions_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    ADD CONSTRAINT "courier_pay_additions_reason_check"
        CHECK ("reason" IS NULL OR length(btrim("reason")) BETWEEN 3 AND 500),
    ADD CONSTRAINT "courier_pay_additions_note_check"
        CHECK ("decision_note" IS NULL OR length("decision_note") <= 500),
    ADD CONSTRAINT "courier_pay_additions_source_check" CHECK (
        ("kind" IN ('WAITING_TIME', 'FAILED_DELIVERY', 'RETURN_TRIP')
            AND "rule_id" IS NOT NULL AND "rule_version" IS NOT NULL
            AND "status" = 'APPROVED' AND "proposed_by" IS NULL
            AND "decided_by" IS NULL AND "decided_at" IS NULL)
        OR ("kind" IN ('BONUS', 'ADJUSTMENT')
            AND "rule_id" IS NULL AND "rule_version" IS NULL
            AND "reason" IS NOT NULL AND "proposed_by" IS NOT NULL
            AND (("status" = 'PROPOSED'
                    AND "decided_by" IS NULL AND "decided_at" IS NULL AND "decision_note" IS NULL)
                OR ("status" <> 'PROPOSED'
                    AND "decided_by" IS NOT NULL AND "decided_at" IS NOT NULL
                    AND "decided_by" <> "proposed_by")))
    );

-- One calculated addition per delivery and kind (a repeated trigger changes nothing).
CREATE UNIQUE INDEX "courier_pay_additions_calculated_key"
    ON "courier_pay_additions"("delivery_id", "kind")
    WHERE "kind" IN ('WAITING_TIME', 'FAILED_DELIVERY', 'RETURN_TRIP');

-- What was recorded never changes; a manual decision is final; calculated rows never change.
CREATE FUNCTION "courier_pay_additions_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'courier pay additions are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."status" <> 'PROPOSED' THEN
        RAISE EXCEPTION 'a decided courier pay addition is final' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW."id", NEW."delivery_id", NEW."assignment_id", NEW."courier_id", NEW."market_id",
        NEW."currency", NEW."kind", NEW."amount_minor", NEW."reason", NEW."proposed_by",
        NEW."created_at")
       IS DISTINCT FROM
       (OLD."id", OLD."delivery_id", OLD."assignment_id", OLD."courier_id", OLD."market_id",
        OLD."currency", OLD."kind", OLD."amount_minor", OLD."reason", OLD."proposed_by",
        OLD."created_at") THEN
        RAISE EXCEPTION 'what a courier pay addition recorded cannot change' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "courier_pay_additions_guard" BEFORE UPDATE OR DELETE ON "courier_pay_additions"
    FOR EACH ROW EXECUTE FUNCTION "courier_pay_additions_guard"();
REVOKE DELETE, TRUNCATE ON "courier_pay_additions" FROM app_runtime;
