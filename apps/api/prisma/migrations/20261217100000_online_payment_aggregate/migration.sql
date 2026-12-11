-- CreateEnum
CREATE TYPE "PaymentAttemptStatus" AS ENUM ('CREATED', 'REQUIRES_ACTION', 'PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'EXPIRED', 'VOIDED', 'UNKNOWN');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "captured_minor" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "collection_mode" TEXT,
ADD COLUMN     "expiry_grace_seconds" INTEGER,
ADD COLUMN     "max_attempts" INTEGER,
ADD COLUMN     "payment_deadline" TIMESTAMPTZ(3),
ADD COLUMN     "primary_attempt_id" UUID,
ADD COLUMN     "refund_reserved_minor" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "refunded_minor" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "payment_attempts" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "provider_config_id" UUID NOT NULL,
    "provider_key" TEXT NOT NULL,
    "provider_mode" TEXT NOT NULL,
    "provider_account_ref" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "provider_session_ref" TEXT,
    "provider_payment_ref" TEXT,
    "action_url" TEXT,
    "action_expires_at" TIMESTAMPTZ(3),
    "status" "PaymentAttemptStatus" NOT NULL,
    "capture_role" TEXT,
    "authorized_minor" BIGINT NOT NULL DEFAULT 0,
    "captured_minor" BIGINT NOT NULL DEFAULT 0,
    "refund_reserved_minor" BIGINT NOT NULL DEFAULT 0,
    "refunded_minor" BIGINT NOT NULL DEFAULT 0,
    "fee_minor" BIGINT,
    "fee_currency" CHAR(3),
    "last_failure_code" TEXT,
    "provider_status" TEXT,
    "last_provider_event_at" TIMESTAMPTZ(3),
    "sync_requested_at" TIMESTAMPTZ(3),
    "expire_requested_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_transitions" (
    "id" UUID NOT NULL,
    "subject_type" TEXT NOT NULL,
    "subject_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" TEXT,
    "source" TEXT NOT NULL,
    "provider_event_id" TEXT,
    "reason_code" TEXT NOT NULL,
    "note" TEXT,
    "request_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_transitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_reconciliation_cases" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "subject_type" TEXT NOT NULL,
    "subject_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "provider_config_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "check_count" INTEGER NOT NULL DEFAULT 0,
    "next_check_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "escalated_at" TIMESTAMPTZ(3),
    "locked_until" TIMESTAMPTZ(3),
    "lease_token" TEXT,
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "proposed_by" UUID,
    "proposed_at" TIMESTAMPTZ(3),
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "resolution_evidence" JSONB,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_reconciliation_cases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_idempotency_key_key" ON "payment_attempts"("idempotency_key");

-- CreateIndex
CREATE INDEX "payment_attempts_order_id_idx" ON "payment_attempts"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_payment_id_sequence_key" ON "payment_attempts"("payment_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_provider_config_id_provider_session_ref_key" ON "payment_attempts"("provider_config_id", "provider_session_ref");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempts_provider_config_id_provider_payment_ref_key" ON "payment_attempts"("provider_config_id", "provider_payment_ref");

-- CreateIndex
CREATE INDEX "payment_transitions_payment_id_created_at_idx" ON "payment_transitions"("payment_id", "created_at");

-- CreateIndex
CREATE INDEX "payment_reconciliation_cases_status_next_check_at_idx" ON "payment_reconciliation_cases"("status", "next_check_at");

-- Pre-check: one obligation per (order, method). Fail loudly if history already breaks that.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "payments" GROUP BY "order_id", "method" HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'duplicate (order_id, method) rows exist in payments; resolve them before this migration';
    END IF;
END;
$$;

-- CreateIndex
CREATE UNIQUE INDEX "payments_order_id_method_key" ON "payments"("order_id", "method");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_primary_attempt_id_fkey" FOREIGN KEY ("primary_attempt_id") REFERENCES "payment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_provider_config_id_fkey" FOREIGN KEY ("provider_config_id") REFERENCES "payment_provider_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transitions" ADD CONSTRAINT "payment_transitions_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_reconciliation_cases" ADD CONSTRAINT "payment_reconciliation_cases_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_reconciliation_cases" ADD CONSTRAINT "payment_reconciliation_cases_provider_config_id_fkey" FOREIGN KEY ("provider_config_id") REFERENCES "payment_provider_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written (T-PAYMENT-001, ADR-0036, docs/payment-lifecycle.md §3) ────────────────────────

-- The circular FK payments.primary_attempt_id → payment_attempts is deferrable, so a later slice
-- can create both rows in either order inside one transaction.
ALTER TABLE "payments" ALTER CONSTRAINT "payments_primary_attempt_id_fkey" DEFERRABLE INITIALLY IMMEDIATE;

-- §3.1 payments: online columns, per-method rules.
ALTER TABLE "payments"
    ADD CONSTRAINT "payments_collection_mode_check" CHECK (
        ("method" = 'CASH') = ("collection_mode" IS NULL)
        AND ("collection_mode" IS NULL OR "collection_mode" IN
             ('CAPTURE_AT_CHECKOUT', 'AUTHORIZE_THEN_CAPTURE_AT_ACCEPTANCE'))),
    ADD CONSTRAINT "payments_online_snapshot_check" CHECK (
        ("method" = 'ONLINE'
            AND "payment_deadline" IS NOT NULL AND "expiry_grace_seconds" IS NOT NULL
            AND "max_attempts" IS NOT NULL AND "expiry_grace_seconds" BETWEEN 0 AND 900
            AND "max_attempts" BETWEEN 1 AND 5)
        OR ("method" = 'CASH'
            AND "payment_deadline" IS NULL AND "expiry_grace_seconds" IS NULL
            AND "max_attempts" IS NULL AND "primary_attempt_id" IS NULL)),
    ADD CONSTRAINT "payments_captured_check" CHECK (
        "captured_minor" BETWEEN 0 AND "expected_minor"
        AND ("method" = 'ONLINE' OR "captured_minor" = 0)
        AND (("status" = 'CAPTURED') = ("primary_attempt_id" IS NOT NULL))
        AND ("status" <> 'CAPTURED' OR "captured_minor" = "expected_minor")),
    ADD CONSTRAINT "payments_refund_counters_check" CHECK (
        "refunded_minor" >= 0 AND "refunded_minor" <= "refund_reserved_minor"
        AND "refund_reserved_minor" <= coalesce("collected_minor", 0)
        AND ("method" = 'CASH' OR ("refund_reserved_minor" = 0 AND "refunded_minor" = 0)));

-- §3.2 payment_attempts.
ALTER TABLE "payment_attempts"
    ADD CONSTRAINT "payment_attempts_identity_check" CHECK (
        "sequence" >= 1
        AND "currency" ~ '^[A-Z]{3}$'
        AND "amount_minor" BETWEEN 1 AND 1000000000000000
        AND "provider_mode" IN ('SANDBOX', 'PRODUCTION')
        AND "idempotency_key" = 'payment-attempt:' || "id"::text),
    ADD CONSTRAINT "payment_attempts_capture_role_check" CHECK (
        "capture_role" IN ('PRIMARY', 'UNAPPLIED')
        OR "capture_role" IS NULL),
    ADD CONSTRAINT "payment_attempts_role_status_check" CHECK (
        ("capture_role" IS NOT NULL) = ("status" = 'CAPTURED')),
    ADD CONSTRAINT "payment_attempts_counters_check" CHECK (
        "authorized_minor" >= 0
        AND "refunded_minor" >= 0
        AND "refunded_minor" <= "refund_reserved_minor"
        AND "refund_reserved_minor" <= "captured_minor"
        AND ("status" <> 'CAPTURED' OR "captured_minor" > 0)),
    -- A PRIMARY capture never exceeds the obligation. An UNAPPLIED capture records the real
    -- amount, whatever it is.
    ADD CONSTRAINT "payment_attempts_primary_amount_check" CHECK (
        "capture_role" IS DISTINCT FROM 'PRIMARY'
        OR ("captured_minor" <= "amount_minor" AND "authorized_minor" <= "amount_minor")),
    ADD CONSTRAINT "payment_attempts_fee_check" CHECK (
        ("fee_minor" IS NULL AND "fee_currency" IS NULL)
        OR ("fee_minor" >= 0 AND "fee_currency" ~ '^[A-Z]{3}$')),
    -- The hosted-page URL is a bearer link: gone once the attempt ends.
    ADD CONSTRAINT "payment_attempts_action_url_check" CHECK (
        "action_url" IS NULL OR "status" IN ('CREATED', 'REQUIRES_ACTION', 'PENDING', 'UNKNOWN'));

-- The duplicate-collection barrier: at most one live attempt, and at most one PRIMARY capture,
-- per payment.
CREATE UNIQUE INDEX "payment_attempts_one_live" ON "payment_attempts" ("payment_id")
    WHERE "status" IN ('CREATED', 'REQUIRES_ACTION', 'PENDING', 'AUTHORIZED', 'UNKNOWN');
CREATE UNIQUE INDEX "payment_attempts_one_primary" ON "payment_attempts" ("payment_id")
    WHERE "capture_role" = 'PRIMARY';

-- Online obligation: the frozen amount and snapshots never change; the status moves only along
-- the approved edges (D-005 + D-035); the primary attempt is set once, and only to a PRIMARY
-- captured attempt of the same payment.
CREATE FUNCTION "payments_online_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    attempt record;
BEGIN
    IF OLD."method" <> 'ONLINE' THEN
        RETURN NEW;
    END IF;
    IF NEW."expected_minor" <> OLD."expected_minor" THEN
        RAISE EXCEPTION 'the online obligation amount is frozen' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."collection_mode" IS DISTINCT FROM OLD."collection_mode"
       OR NEW."payment_deadline" IS DISTINCT FROM OLD."payment_deadline"
       OR NEW."expiry_grace_seconds" IS DISTINCT FROM OLD."expiry_grace_seconds"
       OR NEW."max_attempts" IS DISTINCT FROM OLD."max_attempts" THEN
        RAISE EXCEPTION 'the online payment snapshot is immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."primary_attempt_id" IS NOT NULL
       AND NEW."primary_attempt_id" IS DISTINCT FROM OLD."primary_attempt_id" THEN
        RAISE EXCEPTION 'the primary attempt is set once' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."captured_minor" < OLD."captured_minor" THEN
        RAISE EXCEPTION 'captured money never decreases' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."primary_attempt_id" IS NOT NULL AND OLD."primary_attempt_id" IS NULL THEN
        SELECT "payment_id", "capture_role", "status", "captured_minor"
          INTO attempt FROM "payment_attempts" WHERE "id" = NEW."primary_attempt_id";
        IF NOT FOUND OR attempt."payment_id" <> NEW."id"
           OR attempt."capture_role" IS DISTINCT FROM 'PRIMARY'
           OR attempt."status" <> 'CAPTURED'
           OR attempt."captured_minor" <> NEW."captured_minor" THEN
            RAISE EXCEPTION 'the primary attempt must be this payment''s PRIMARY captured attempt'
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    IF NEW."status" <> OLD."status" THEN
        IF NOT (
            -- O2
            (NEW."status" = 'REQUIRES_ACTION' AND OLD."status" IN ('PENDING', 'UNKNOWN'))
            -- O3
            OR (NEW."status" = 'PENDING' AND OLD."status" IN ('REQUIRES_ACTION', 'UNKNOWN'))
            -- O4
            OR (NEW."status" = 'UNKNOWN' AND OLD."status" IN ('PENDING', 'REQUIRES_ACTION'))
            -- O5 (D-028 mode only; the application never offers it today)
            OR (NEW."status" = 'AUTHORIZED' AND OLD."status" IN ('PENDING', 'REQUIRES_ACTION', 'UNKNOWN'))
            -- O6
            OR (NEW."status" = 'CAPTURED'
                AND OLD."status" IN ('PENDING', 'REQUIRES_ACTION', 'UNKNOWN', 'AUTHORIZED'))
            -- O7
            OR (NEW."status" = 'EXPIRED' AND OLD."status" IN ('PENDING', 'REQUIRES_ACTION', 'UNKNOWN'))
            -- O8
            OR (NEW."status" = 'FAILED' AND OLD."status" IN ('PENDING', 'REQUIRES_ACTION'))
            -- O9
            OR (NEW."status" = 'VOIDED'
                AND OLD."status" IN ('PENDING', 'REQUIRES_ACTION', 'UNKNOWN', 'AUTHORIZED'))
        ) THEN
            RAISE EXCEPTION 'online payment transition % -> % is not allowed', OLD."status", NEW."status"
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'payment version must increase by one' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "payments_online_guard" BEFORE UPDATE ON "payments"
    FOR EACH ROW EXECUTE FUNCTION "payments_online_guard"();

-- Attempts: bound to their payment, amount and provider for life; money only grows; the status
-- moves only along §2.2; nothing is ever deleted.
CREATE FUNCTION "payment_attempts_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    pay record;
    config record;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'payment attempts are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        SELECT "order_id", "market_id", "currency", "expected_minor", "method", "max_attempts"
          INTO pay FROM "payments" WHERE "id" = NEW."payment_id";
        IF NOT FOUND OR pay."method" <> 'ONLINE' THEN
            RAISE EXCEPTION 'attempts belong to an ONLINE payment' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."order_id" <> pay."order_id" OR NEW."market_id" <> pay."market_id"
           OR NEW."currency" <> pay."currency" THEN
            RAISE EXCEPTION 'attempt order, market and currency must equal the payment''s'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."amount_minor" <> pay."expected_minor" THEN
            RAISE EXCEPTION 'attempt amount must equal the obligation' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."sequence" > pay."max_attempts" THEN
            RAISE EXCEPTION 'attempt limit reached' USING ERRCODE = 'check_violation';
        END IF;
        SELECT "provider_key", "mode" INTO config
          FROM "payment_provider_configs" WHERE "id" = NEW."provider_config_id";
        IF NOT FOUND OR config."provider_key" <> NEW."provider_key" OR config."mode" <> NEW."provider_mode" THEN
            RAISE EXCEPTION 'attempt provider key and mode must be copied from its config'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."status" <> 'CREATED' OR NEW."capture_role" IS NOT NULL
           OR NEW."captured_minor" <> 0 OR NEW."authorized_minor" <> 0
           OR NEW."refund_reserved_minor" <> 0 OR NEW."refunded_minor" <> 0 THEN
            RAISE EXCEPTION 'an attempt starts CREATED with no money' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW."payment_id" <> OLD."payment_id" OR NEW."order_id" <> OLD."order_id"
       OR NEW."market_id" <> OLD."market_id" OR NEW."sequence" <> OLD."sequence"
       OR NEW."amount_minor" <> OLD."amount_minor" OR NEW."currency" <> OLD."currency"
       OR NEW."provider_config_id" <> OLD."provider_config_id"
       OR NEW."provider_key" <> OLD."provider_key" OR NEW."provider_mode" <> OLD."provider_mode"
       OR NEW."idempotency_key" <> OLD."idempotency_key" THEN
        RAISE EXCEPTION 'attempt identity, amount and provider are immutable'
            USING ERRCODE = 'check_violation';
    END IF;
    IF (OLD."provider_session_ref" IS NOT NULL AND NEW."provider_session_ref" IS DISTINCT FROM OLD."provider_session_ref")
       OR (OLD."provider_payment_ref" IS NOT NULL AND NEW."provider_payment_ref" IS DISTINCT FROM OLD."provider_payment_ref")
       OR (OLD."provider_account_ref" IS NOT NULL AND NEW."provider_account_ref" IS DISTINCT FROM OLD."provider_account_ref")
       OR (OLD."capture_role" IS NOT NULL AND NEW."capture_role" IS DISTINCT FROM OLD."capture_role")
       OR (OLD."fee_minor" IS NOT NULL
           AND (NEW."fee_minor" IS DISTINCT FROM OLD."fee_minor"
                OR NEW."fee_currency" IS DISTINCT FROM OLD."fee_currency")) THEN
        RAISE EXCEPTION 'provider references, capture role and fee are set once'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."captured_minor" < OLD."captured_minor" OR NEW."authorized_minor" < OLD."authorized_minor" THEN
        RAISE EXCEPTION 'captured and authorized money never decrease' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" <> OLD."status" THEN
        IF NOT (
            (OLD."status" = 'CREATED' AND NEW."status" IN ('REQUIRES_ACTION', 'UNKNOWN', 'FAILED'))   -- A2 A3 A4
            OR (OLD."status" = 'UNKNOWN' AND NEW."status" = 'REQUIRES_ACTION')                       -- A2
            OR (OLD."status" IN ('REQUIRES_ACTION', 'UNKNOWN') AND NEW."status" = 'PENDING')          -- A5
            OR (OLD."status" IN ('REQUIRES_ACTION', 'PENDING', 'UNKNOWN') AND NEW."status" = 'AUTHORIZED') -- A6
            OR (OLD."status" IN ('REQUIRES_ACTION', 'PENDING', 'UNKNOWN', 'AUTHORIZED')
                AND NEW."status" = 'CAPTURED')                                                       -- A7
            OR (OLD."status" IN ('REQUIRES_ACTION', 'PENDING', 'UNKNOWN') AND NEW."status" = 'EXPIRED') -- A8
            OR (OLD."status" IN ('PENDING', 'UNKNOWN') AND NEW."status" = 'FAILED')                   -- A9
            OR (OLD."status" = 'AUTHORIZED' AND NEW."status" = 'VOIDED')                              -- A10
            OR (OLD."status" IN ('CREATED', 'REQUIRES_ACTION', 'PENDING', 'AUTHORIZED')
                AND NEW."status" = 'UNKNOWN')                                                        -- A11
            OR (OLD."status" IN ('EXPIRED', 'FAILED', 'VOIDED') AND NEW."status" = 'CAPTURED'
                AND NEW."capture_role" = 'UNAPPLIED')                                                -- A12
        ) THEN
            RAISE EXCEPTION 'attempt transition % -> % is not allowed', OLD."status", NEW."status"
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'attempt version must increase by one' USING ERRCODE = 'check_violation';
        END IF;
    ELSIF OLD."status" = 'CAPTURED' AND NEW."captured_minor" <> OLD."captured_minor" THEN
        RAISE EXCEPTION 'a captured attempt keeps its single captured amount'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "payment_attempts_guard" BEFORE INSERT OR UPDATE OR DELETE ON "payment_attempts"
    FOR EACH ROW EXECUTE FUNCTION "payment_attempts_guard"();
CREATE TRIGGER "payment_attempts_no_truncate" BEFORE TRUNCATE ON "payment_attempts"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
REVOKE DELETE, TRUNCATE ON "payment_attempts" FROM app_runtime;

-- §3.3 payment_transitions: append-only history.
ALTER TABLE "payment_transitions"
    ADD CONSTRAINT "payment_transitions_values_check" CHECK (
        "subject_type" IN ('PAYMENT', 'ATTEMPT', 'REFUND', 'REFUND_REQUEST', 'CASE')
        AND "source" IN ('API', 'WEBHOOK', 'SYNC', 'RECONCILIATION', 'SYSTEM', 'ADMIN')
        AND "actor_type" IN ('USER', 'SYSTEM', 'PROVIDER')
        AND length("reason_code") BETWEEN 1 AND 64);
CREATE TRIGGER "payment_transitions_immutable" BEFORE UPDATE OR DELETE ON "payment_transitions"
    FOR EACH ROW EXECUTE FUNCTION "order_records_immutable"();
CREATE TRIGGER "payment_transitions_no_truncate" BEFORE TRUNCATE ON "payment_transitions"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
REVOKE UPDATE, DELETE, TRUNCATE ON "payment_transitions" FROM app_runtime;

-- §3.7 payment_reconciliation_cases. The engine that works them is S5; S1 records them.
ALTER TABLE "payment_reconciliation_cases"
    ADD CONSTRAINT "payment_reconciliation_cases_values_check" CHECK (
        "kind" IN ('REFUND_PENDING_S4', 'ATTEMPT_CREATE_UNKNOWN', 'ATTEMPT_UNKNOWN', 'REFUND_UNKNOWN',
                   'UNAPPLIED_CAPTURE', 'AMOUNT_MISMATCH', 'STATE_CONFLICT', 'WEBHOOK_UNMATCHED',
                   'REFUND_FAILED', 'REFUND_FAILED_AFTER_SUCCESS', 'FEE_CURRENCY_MISMATCH',
                   'PROVIDER_DISPUTE')
        AND "subject_type" IN ('ATTEMPT', 'REFUND', 'WEBHOOK_EVENT')
        AND "status" IN ('OPEN', 'ESCALATED', 'RESOLUTION_PROPOSED', 'RESOLVED')
        AND ("resolution" IS NULL OR "resolution" IN
             ('PROVIDER_CONFIRMED', 'PROVIDER_NOT_FOUND', 'REFUNDED', 'INFORMATIONAL_CLOSED'))
        AND "check_count" >= 0
        AND jsonb_typeof("evidence") = 'array' AND jsonb_array_length("evidence") <= 50),
    ADD CONSTRAINT "payment_reconciliation_cases_resolved_check" CHECK (
        "status" <> 'RESOLVED' OR "resolution" IS NOT NULL),
    ADD CONSTRAINT "payment_reconciliation_cases_four_eyes_check" CHECK (
        "resolved_by" IS NULL OR "proposed_by" IS NULL OR "resolved_by" <> "proposed_by");
-- One open case per subject and kind.
CREATE UNIQUE INDEX "payment_reconciliation_cases_one_open" ON "payment_reconciliation_cases"
    ("kind", "subject_type", "subject_id") WHERE "status" <> 'RESOLVED';
REVOKE DELETE, TRUNCATE ON "payment_reconciliation_cases" FROM app_runtime;

-- An online order that is cancelled or expires while unpaid was never placed: it keeps NULL
-- placement times (ADR-0036 §3.1; orders_guard still allows only AWAITING_PAYMENT -> CANCELLED).
ALTER TABLE "orders" DROP CONSTRAINT "orders_placed_check",
    ADD CONSTRAINT "orders_placed_check" CHECK (
        "status" IN ('AWAITING_PAYMENT', 'CANCELLED')
        OR ("placed_at" IS NOT NULL AND "acceptance_deadline" IS NOT NULL));
