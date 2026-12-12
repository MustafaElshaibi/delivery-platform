-- T-SETTLEMENT-004 R4 (ADR-0038, settlement-lifecycle §4 and §6): settlement runs, statements,
-- immutable statement lines, entry claims and carries. Payouts, collections and their counter
-- triggers are R6. Additive only: no existing table changes (claims add a FK to ledger_entries).

-- Equality operators on text/uuid inside a GiST exclusion constraint.
CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA extensions;

-- CreateTable
CREATE TABLE "settlement_runs" (
    "id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "stream" TEXT NOT NULL,
    "cutoff_at" TIMESTAMPTZ(3) NOT NULL,
    "trigger" TEXT NOT NULL,
    "policy_revision_id" UUID,
    "requested_by" UUID,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "lease_until" TIMESTAMPTZ(3),
    "statement_count" INTEGER NOT NULL DEFAULT 0,
    "skipped" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_statements" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "stream" TEXT NOT NULL,
    "party_type" TEXT NOT NULL,
    "party_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "period_start" TIMESTAMPTZ(3) NOT NULL DEFAULT '-infinity'::timestamp with time zone,
    "period_end" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "brought_forward_minor" BIGINT NOT NULL,
    "period_net_minor" BIGINT NOT NULL,
    "net_minor" BIGINT NOT NULL,
    "payable_minor" BIGINT NOT NULL,
    "receivable_minor" BIGINT NOT NULL,
    "reserved_minor" BIGINT NOT NULL DEFAULT 0,
    "paid_minor" BIGINT NOT NULL DEFAULT 0,
    "collected_minor" BIGINT NOT NULL DEFAULT 0,
    "content_hash" TEXT NOT NULL,
    "line_count" INTEGER NOT NULL,
    "submitted_by" UUID,
    "submitted_at" TIMESTAMPTZ(3),
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "approved_hash" TEXT,
    "normalisation_transaction_id" UUID,
    "carried_to_statement_id" UUID,
    "voided_by" UUID,
    "void_reason" TEXT,
    "returned_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_txid" BIGINT NOT NULL DEFAULT txid_current(),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_statement_lines" (
    "id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "line_type" TEXT NOT NULL,
    "ledger_entry_id" UUID,
    "ledger_transaction_id" UUID,
    "occurred_at" TIMESTAMPTZ(3),
    "kind" TEXT,
    "source_type" TEXT,
    "source_id" TEXT,
    "order_id" UUID,
    "account_code" TEXT NOT NULL,
    "side" "LedgerSide" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "effect_minor" BIGINT NOT NULL,
    "carried_from_statement_id" UUID,

    CONSTRAINT "settlement_statement_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_entry_claims" (
    "ledger_entry_id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "claim_type" TEXT NOT NULL,

    CONSTRAINT "settlement_entry_claims_pkey" PRIMARY KEY ("ledger_entry_id")
);

-- CreateTable
CREATE TABLE "settlement_carries" (
    "from_statement_id" UUID NOT NULL,
    "to_statement_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,

    CONSTRAINT "settlement_carries_pkey" PRIMARY KEY ("from_statement_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "settlement_runs_market_id_stream_cutoff_at_key" ON "settlement_runs"("market_id", "stream", "cutoff_at");

-- CreateIndex
CREATE INDEX "settlement_statements_party_id_stream_market_id_idx" ON "settlement_statements"("party_id", "stream", "market_id");

-- CreateIndex
CREATE INDEX "settlement_statements_market_id_stream_status_idx" ON "settlement_statements"("market_id", "stream", "status");

-- CreateIndex
CREATE INDEX "settlement_statements_run_id_idx" ON "settlement_statements"("run_id");

-- CreateIndex
CREATE UNIQUE INDEX "settlement_statement_lines_statement_id_line_no_key" ON "settlement_statement_lines"("statement_id", "line_no");

-- CreateIndex
CREATE INDEX "settlement_entry_claims_statement_id_idx" ON "settlement_entry_claims"("statement_id");

-- CreateIndex
CREATE INDEX "settlement_carries_to_statement_id_idx" ON "settlement_carries"("to_statement_id");

-- AddForeignKey
ALTER TABLE "settlement_runs" ADD CONSTRAINT "settlement_runs_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_statements" ADD CONSTRAINT "settlement_statements_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "settlement_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_statements" ADD CONSTRAINT "settlement_statements_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_statements" ADD CONSTRAINT "settlement_statements_carried_to_statement_id_fkey" FOREIGN KEY ("carried_to_statement_id") REFERENCES "settlement_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_statement_lines" ADD CONSTRAINT "settlement_statement_lines_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "settlement_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_statement_lines" ADD CONSTRAINT "settlement_statement_lines_carried_from_statement_id_fkey" FOREIGN KEY ("carried_from_statement_id") REFERENCES "settlement_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_entry_claims" ADD CONSTRAINT "settlement_entry_claims_ledger_entry_id_fkey" FOREIGN KEY ("ledger_entry_id") REFERENCES "ledger_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_entry_claims" ADD CONSTRAINT "settlement_entry_claims_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "settlement_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_carries" ADD CONSTRAINT "settlement_carries_from_statement_id_fkey" FOREIGN KEY ("from_statement_id") REFERENCES "settlement_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_carries" ADD CONSTRAINT "settlement_carries_to_statement_id_fkey" FOREIGN KEY ("to_statement_id") REFERENCES "settlement_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Values ──────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "settlement_runs"
    ADD CONSTRAINT "settlement_runs_values_check" CHECK (
        "stream" IN ('MERCHANT', 'COURIER_EARNINGS')
        AND "trigger" IN ('SCHEDULED', 'MANUAL')
        AND "status" IN ('PENDING', 'BUILDING', 'DONE', 'FAILED')
        AND "statement_count" >= 0
        AND jsonb_typeof("skipped") = 'array'),
    ADD CONSTRAINT "settlement_runs_trigger_check" CHECK (
        ("trigger" <> 'SCHEDULED' OR "policy_revision_id" IS NOT NULL)
        AND ("trigger" <> 'MANUAL' OR "requested_by" IS NOT NULL));

ALTER TABLE "settlement_statements"
    ADD CONSTRAINT "settlement_statements_values_check" CHECK (
        "stream" IN ('MERCHANT', 'COURIER_EARNINGS')
        AND "party_type" IN ('MERCHANT', 'COURIER')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PAYOUT_PROCESSING',
            'PARTIALLY_PAID', 'PAYOUT_FAILED', 'PAYOUT_UNKNOWN', 'PAID', 'CARRIED_FORWARD', 'VOIDED')
        AND "content_hash" ~ '^[0-9a-f]{64}$'
        AND "line_count" >= 0
        AND "version" >= 1),
    ADD CONSTRAINT "settlement_statements_party_check" CHECK (
        ("stream" = 'MERCHANT') = ("party_type" = 'MERCHANT')),
    ADD CONSTRAINT "settlement_statements_period_check" CHECK (
        "period_start" < "period_end" AND "period_end" < 'infinity'),
    ADD CONSTRAINT "settlement_statements_net_check" CHECK (
        "net_minor" = "brought_forward_minor" + "period_net_minor"),
    ADD CONSTRAINT "settlement_statements_bounds_check" CHECK (
        "brought_forward_minor" BETWEEN -1000000000000000 AND 1000000000000000
        AND "period_net_minor" BETWEEN -1000000000000000 AND 1000000000000000
        AND "net_minor" BETWEEN -1000000000000000 AND 1000000000000000),
    ADD CONSTRAINT "settlement_statements_sides_check" CHECK (
        "payable_minor" = GREATEST("net_minor", 0)
        AND "receivable_minor" = GREATEST(-"net_minor", 0)),
    ADD CONSTRAINT "settlement_statements_counters_check" CHECK (
        "reserved_minor" >= 0 AND "paid_minor" >= 0 AND "collected_minor" >= 0
        AND "reserved_minor" + "paid_minor" <= "payable_minor"
        AND "collected_minor" <= "receivable_minor"),
    -- Four eyes by user id (D-017b).
    ADD CONSTRAINT "settlement_statements_four_eyes_check" CHECK (
        "approved_by" IS NULL OR ("submitted_by" IS NOT NULL AND "approved_by" <> "submitted_by")),
    ADD CONSTRAINT "settlement_statements_approved_hash_check" CHECK (
        "approved_hash" IS NULL OR "approved_hash" = "content_hash"),
    ADD CONSTRAINT "settlement_statements_state_check" CHECK (
        ("status" IN ('DRAFT', 'PENDING_APPROVAL', 'VOIDED'))
            = ("approved_by" IS NULL AND "approved_at" IS NULL AND "approved_hash" IS NULL)
        AND ("status" IN ('DRAFT', 'PENDING_APPROVAL', 'VOIDED')
            OR ("approved_by" IS NOT NULL AND "approved_at" IS NOT NULL AND "approved_hash" IS NOT NULL))
        AND ("status" <> 'PENDING_APPROVAL' OR ("submitted_by" IS NOT NULL AND "submitted_at" IS NOT NULL))
        AND (("status" = 'VOIDED') = ("voided_by" IS NOT NULL))
        AND (("status" = 'VOIDED') = ("void_reason" IS NOT NULL))
        AND ("void_reason" IS NULL OR length(btrim("void_reason")) BETWEEN 3 AND 500)
        AND (("status" = 'CARRIED_FORWARD') = ("carried_to_statement_id" IS NOT NULL)));

-- ── No overlapping live periods, one open draft ─────────────────────────────────────────────────
ALTER TABLE "settlement_statements"
    ADD CONSTRAINT "settlement_statements_no_overlap" EXCLUDE USING gist (
        "stream" WITH =, "party_id" WITH =, "market_id" WITH =,
        tstzrange("period_start", "period_end", '(]') WITH &&)
    WHERE ("status" <> 'VOIDED');

CREATE UNIQUE INDEX "settlement_statements_one_open_draft"
    ON "settlement_statements" ("stream", "party_id", "market_id")
    WHERE "status" IN ('DRAFT', 'PENDING_APPROVAL');

ALTER TABLE "settlement_statement_lines"
    ADD CONSTRAINT "settlement_statement_lines_values_check" CHECK (
        "line_type" IN ('ENTRY', 'BROUGHT_FORWARD')
        AND "line_no" >= 1
        AND "account_code" IN ('merchant_payable', 'merchant_receivable', 'courier_payable')
        AND "amount_minor" > 0
        AND "effect_minor" = CASE WHEN "side" = 'CREDIT' THEN "amount_minor" ELSE -"amount_minor" END),
    ADD CONSTRAINT "settlement_statement_lines_entry_check" CHECK (
        ("line_type" = 'ENTRY') = ("ledger_entry_id" IS NOT NULL)
        AND ("line_type" <> 'ENTRY' OR ("ledger_transaction_id" IS NOT NULL
            AND "occurred_at" IS NOT NULL AND "kind" IS NOT NULL
            AND "source_type" IS NOT NULL AND "source_id" IS NOT NULL))),
    ADD CONSTRAINT "settlement_statement_lines_carried_check" CHECK (
        ("line_type" = 'BROUGHT_FORWARD') = ("carried_from_statement_id" IS NOT NULL));

ALTER TABLE "settlement_entry_claims"
    ADD CONSTRAINT "settlement_entry_claims_type_check" CHECK ("claim_type" IN ('PERIOD', 'OWN_POSTING'));

ALTER TABLE "settlement_carries"
    ADD CONSTRAINT "settlement_carries_values_check" CHECK (
        "amount_minor" <> 0 AND "from_statement_id" <> "to_statement_id");

-- ── Guards. Triggers fire for every role, the table owner included. ─────────────────────────────
CREATE FUNCTION "settlement_no_truncate"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% records are never truncated', TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "settlement_runs_no_truncate" BEFORE TRUNCATE ON "settlement_runs"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();
CREATE TRIGGER "settlement_statements_no_truncate" BEFORE TRUNCATE ON "settlement_statements"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();
CREATE TRIGGER "settlement_statement_lines_no_truncate" BEFORE TRUNCATE ON "settlement_statement_lines"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();
CREATE TRIGGER "settlement_entry_claims_no_truncate" BEFORE TRUNCATE ON "settlement_entry_claims"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();
CREATE TRIGGER "settlement_carries_no_truncate" BEFORE TRUNCATE ON "settlement_carries"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();

CREATE FUNCTION "settlement_runs_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'settlement runs are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."id" <> OLD."id" OR NEW."market_id" <> OLD."market_id" OR NEW."stream" <> OLD."stream"
       OR NEW."cutoff_at" <> OLD."cutoff_at" OR NEW."trigger" <> OLD."trigger"
       OR NEW."policy_revision_id" IS DISTINCT FROM OLD."policy_revision_id"
       OR NEW."requested_by" IS DISTINCT FROM OLD."requested_by"
       OR NEW."created_at" <> OLD."created_at" THEN
        RAISE EXCEPTION 'settlement run identity is immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" = 'DONE' THEN
        RAISE EXCEPTION 'a finished settlement run is final' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" <> OLD."status" AND NOT (
        (OLD."status" IN ('PENDING', 'FAILED') AND NEW."status" = 'BUILDING')
        OR (OLD."status" = 'BUILDING' AND NEW."status" IN ('DONE', 'FAILED'))
    ) THEN
        RAISE EXCEPTION 'settlement run transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "settlement_runs_guard" BEFORE UPDATE OR DELETE ON "settlement_runs"
    FOR EACH ROW EXECUTE FUNCTION "settlement_runs_guard"();

-- Statements: born DRAFT; only the §4.1 edges, each changing only its own columns; the counters
-- move only from a nested (counter) trigger, which R6 adds with payouts and collections.
CREATE FUNCTION "settlement_statements_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    counters CONSTANT text[] := ARRAY['reserved_minor', 'paid_minor', 'collected_minor'];
    allowed text[];
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'settlement statements are never deleted'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'DRAFT' OR NEW."version" <> 1 OR NEW."created_txid" <> txid_current()
           OR NEW."reserved_minor" <> 0 OR NEW."paid_minor" <> 0 OR NEW."collected_minor" <> 0
           OR NEW."submitted_by" IS NOT NULL OR NEW."submitted_at" IS NOT NULL
           OR NEW."normalisation_transaction_id" IS NOT NULL OR NEW."returned_reason" IS NOT NULL THEN
            RAISE EXCEPTION 'a settlement statement starts as a plain DRAFT'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "markets" m
                        WHERE m."id" = NEW."market_id" AND m."currency_code" = NEW."currency") THEN
            RAISE EXCEPTION 'statement currency must be its market''s currency'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "settlement_runs" r
                        WHERE r."id" = NEW."run_id" AND r."market_id" = NEW."market_id"
                          AND r."stream" = NEW."stream" AND r."cutoff_at" = NEW."period_end") THEN
            RAISE EXCEPTION 'statement market, stream and period end must be its run''s'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    IF (NEW."reserved_minor", NEW."paid_minor", NEW."collected_minor")
       IS DISTINCT FROM (OLD."reserved_minor", OLD."paid_minor", OLD."collected_minor")
       AND NOT (coalesce(current_setting('settlement.counter_update', true), '') = 'on'
                AND pg_trigger_depth() > 1) THEN
        RAISE EXCEPTION 'statement counters are maintained by payout and collection triggers only'
            USING ERRCODE = 'check_violation';
    END IF;

    IF NEW."status" = OLD."status" THEN
        allowed := ARRAY[]::text[];
    ELSIF OLD."status" = 'DRAFT' AND NEW."status" = 'PENDING_APPROVAL' THEN
        allowed := ARRAY['submitted_by', 'submitted_at', 'returned_reason'];
    ELSIF OLD."status" = 'DRAFT' AND NEW."status" = 'VOIDED' THEN
        allowed := ARRAY['voided_by', 'void_reason'];
    ELSIF OLD."status" = 'PENDING_APPROVAL' AND NEW."status" = 'DRAFT' THEN
        allowed := ARRAY['submitted_by', 'submitted_at', 'returned_reason'];
    ELSIF OLD."status" = 'PENDING_APPROVAL' AND NEW."status" = 'APPROVED' THEN
        allowed := ARRAY['approved_by', 'approved_at', 'approved_hash', 'normalisation_transaction_id'];
    ELSIF OLD."status" IN ('APPROVED', 'PAYOUT_FAILED', 'PARTIALLY_PAID')
          AND NEW."status" = 'CARRIED_FORWARD' THEN
        allowed := ARRAY['carried_to_statement_id'];
        -- Only once the carrier holding this remainder is itself approved, with nothing reserved.
        IF OLD."reserved_minor" <> 0 OR NOT EXISTS (
            SELECT 1 FROM "settlement_carries" c
              JOIN "settlement_statements" t ON t."id" = c."to_statement_id"
             WHERE c."from_statement_id" = OLD."id" AND t."id" = NEW."carried_to_statement_id"
               AND t."status" NOT IN ('DRAFT', 'PENDING_APPROVAL', 'VOIDED')) THEN
            RAISE EXCEPTION 'a statement is carried only into an approved statement holding its carry'
                USING ERRCODE = 'check_violation';
        END IF;
    ELSIF (OLD."status" = 'APPROVED' AND NEW."status" IN ('PAYOUT_PROCESSING', 'PAID'))
       OR (OLD."status" = 'PAYOUT_PROCESSING'
           AND NEW."status" IN ('PAID', 'PARTIALLY_PAID', 'PAYOUT_FAILED', 'PAYOUT_UNKNOWN'))
       OR (OLD."status" IN ('PAYOUT_UNKNOWN', 'PAYOUT_FAILED', 'PARTIALLY_PAID')
           AND NEW."status" = 'PAYOUT_PROCESSING') THEN
        allowed := ARRAY[]::text[];
    ELSE
        RAISE EXCEPTION 'statement transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" <> OLD."status" THEN
        allowed := allowed || ARRAY['status', 'version'];
    END IF;
    -- Everything else (party, market, currency, period, amounts, hash, line count) is immutable.
    IF (to_jsonb(NEW) - (allowed || counters)) IS DISTINCT FROM (to_jsonb(OLD) - (allowed || counters)) THEN
        RAISE EXCEPTION 'settlement statement snapshot is immutable'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "settlement_statements_guard" BEFORE INSERT OR UPDATE OR DELETE ON "settlement_statements"
    FOR EACH ROW EXECUTE FUNCTION "settlement_statements_guard"();

-- At commit, a new statement equals what it claimed: its lines, totals, claims and carries agree.
CREATE FUNCTION "settlement_statements_complete"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    l record;
    claims bigint;
    carries bigint;
BEGIN
    IF EXISTS (SELECT 1 FROM "settlement_statements" WHERE "id" = NEW."id" AND "status" = 'VOIDED') THEN
        RETURN NULL;
    END IF;
    SELECT count(*) AS n,
           count(*) FILTER (WHERE "line_type" = 'ENTRY') AS entries,
           count(*) FILTER (WHERE "line_type" = 'BROUGHT_FORWARD') AS carried,
           coalesce(sum("effect_minor") FILTER (WHERE "line_type" = 'ENTRY'), 0) AS period_net,
           coalesce(sum("effect_minor") FILTER (WHERE "line_type" = 'BROUGHT_FORWARD'), 0) AS brought
      INTO l FROM "settlement_statement_lines" WHERE "statement_id" = NEW."id";
    SELECT count(*) INTO claims FROM "settlement_entry_claims"
     WHERE "statement_id" = NEW."id" AND "claim_type" = 'PERIOD';
    SELECT count(*) INTO carries FROM "settlement_carries" WHERE "to_statement_id" = NEW."id";
    IF l.n <> NEW."line_count" OR l.period_net <> NEW."period_net_minor"
       OR l.brought <> NEW."brought_forward_minor" OR l.entries <> claims OR l.carried <> carries THEN
        RAISE EXCEPTION 'statement lines, totals, claims and carries do not agree'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "settlement_statements_complete" AFTER INSERT ON "settlement_statements"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "settlement_statements_complete"();

-- A void releases everything it held, in the same transaction.
CREATE FUNCTION "settlement_statements_released"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "settlement_entry_claims" WHERE "statement_id" = NEW."id")
       OR EXISTS (SELECT 1 FROM "settlement_carries" WHERE "to_statement_id" = NEW."id") THEN
        RAISE EXCEPTION 'a voided statement keeps no claim or carry' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "settlement_statements_released" AFTER UPDATE ON "settlement_statements"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (NEW."status" = 'VOIDED' AND OLD."status" <> 'VOIDED')
    EXECUTE FUNCTION "settlement_statements_released"();

-- Lines: an immutable snapshot, written only by the transaction that built the statement, each
-- equal to the claim (ENTRY) or carry (BROUGHT_FORWARD) behind it.
CREATE FUNCTION "settlement_statement_lines_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'settlement statement lines are immutable (% not allowed)', TG_OP
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "settlement_statements" s
                    WHERE s."id" = NEW."statement_id" AND s."status" = 'DRAFT'
                      AND s."created_txid" = txid_current()) THEN
        RAISE EXCEPTION 'lines are written only when their statement is built'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."line_type" = 'ENTRY' AND NOT EXISTS (
        SELECT 1 FROM "settlement_entry_claims" c
          JOIN "ledger_entries" e ON e."id" = c."ledger_entry_id"
          JOIN "ledger_accounts" a ON a."id" = e."account_id"
         WHERE c."ledger_entry_id" = NEW."ledger_entry_id" AND c."statement_id" = NEW."statement_id"
           AND c."claim_type" = 'PERIOD' AND e."transaction_id" = NEW."ledger_transaction_id"
           AND a."code" = NEW."account_code" AND e."direction" = NEW."side"
           AND e."amount_minor" = NEW."amount_minor") THEN
        RAISE EXCEPTION 'an entry line must equal a ledger entry claimed by its statement'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."line_type" = 'BROUGHT_FORWARD' AND NOT EXISTS (
        SELECT 1 FROM "settlement_carries" c
         WHERE c."from_statement_id" = NEW."carried_from_statement_id"
           AND c."to_statement_id" = NEW."statement_id" AND c."amount_minor" = NEW."effect_minor") THEN
        RAISE EXCEPTION 'a brought-forward line must equal its carry' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "settlement_statement_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "settlement_statement_lines"
    FOR EACH ROW EXECUTE FUNCTION "settlement_statement_lines_guard"();

-- Claims: the duplicate barrier (primary key) plus party, account, market and currency checks.
CREATE FUNCTION "settlement_entry_claims_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    st record;
    en record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'entry claims are never changed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'DELETE' THEN
        IF NOT EXISTS (SELECT 1 FROM "settlement_statements"
                        WHERE "id" = OLD."statement_id" AND "status" = 'VOIDED') THEN
            RAISE EXCEPTION 'only a voided statement releases its claims'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;
    SELECT * INTO st FROM "settlement_statements" WHERE "id" = NEW."statement_id" FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'claim for an unknown statement' USING ERRCODE = 'foreign_key_violation';
    END IF;
    SELECT a."owner_type"::text AS owner_type, a."owner_id", a."code", a."market_id", a."currency",
           t."occurred_at", t."kind", t."source_type", t."source_id"
      INTO en
      FROM "ledger_entries" e
      JOIN "ledger_accounts" a ON a."id" = e."account_id"
      JOIN "ledger_transactions" t ON t."id" = e."transaction_id"
     WHERE e."id" = NEW."ledger_entry_id";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'claim for an unknown ledger entry' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF en."currency" <> st."currency" THEN
        RAISE EXCEPTION 'claimed entry has another currency' USING ERRCODE = 'check_violation';
    END IF;
    IF en."market_id" IS DISTINCT FROM st."market_id" THEN
        RAISE EXCEPTION 'claimed entry belongs to another market' USING ERRCODE = 'check_violation';
    END IF;
    IF en."owner_type" <> st."party_type" OR en."owner_id" IS DISTINCT FROM st."party_id" THEN
        RAISE EXCEPTION 'claimed entry belongs to another party' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT ((st."stream" = 'MERCHANT' AND en."code" IN ('merchant_payable', 'merchant_receivable'))
         OR (st."stream" = 'COURIER_EARNINGS' AND en."code" = 'courier_payable')) THEN
        RAISE EXCEPTION 'claimed entry is not on an account of the statement''s stream'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."claim_type" = 'PERIOD' THEN
        -- No lower bound: a late-committing entry from before the period is taken by the next one.
        IF st."status" <> 'DRAFT' OR st."created_txid" <> txid_current()
           OR en."occurred_at" > st."period_end" THEN
            RAISE EXCEPTION 'period claims are made while the statement is built, up to its cutoff'
                USING ERRCODE = 'check_violation';
        END IF;
    ELSE
        -- OWN_POSTING: R4 knows only the statement's normalisation. R6 replaces this function when
        -- payouts and collections exist.
        IF NOT (en."kind" = 'settlement.normalised' AND en."source_type" = 'settlement_statement'
                AND en."source_id" = st."id"::text) THEN
            RAISE EXCEPTION 'not a posting of this statement' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "settlement_entry_claims_guard" BEFORE INSERT OR UPDATE OR DELETE ON "settlement_entry_claims"
    FOR EACH ROW EXECUTE FUNCTION "settlement_entry_claims_guard"();

CREATE FUNCTION "settlement_carries_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    src record;
    dst record;
    remainder bigint;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'carries are never changed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'DELETE' THEN
        IF NOT EXISTS (SELECT 1 FROM "settlement_statements"
                        WHERE "id" = OLD."to_statement_id" AND "status" = 'VOIDED') THEN
            RAISE EXCEPTION 'only a voided statement releases its carries'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;
    SELECT * INTO src FROM "settlement_statements" WHERE "id" = NEW."from_statement_id" FOR UPDATE;
    SELECT * INTO dst FROM "settlement_statements" WHERE "id" = NEW."to_statement_id" FOR SHARE;
    IF src."id" IS NULL OR dst."id" IS NULL THEN
        RAISE EXCEPTION 'carry between unknown statements' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF src."party_id" <> dst."party_id" OR src."stream" <> dst."stream"
       OR src."market_id" <> dst."market_id" OR src."currency" <> dst."currency" THEN
        RAISE EXCEPTION 'a carry stays within one party, stream, market and currency'
            USING ERRCODE = 'check_violation';
    END IF;
    IF src."status" NOT IN ('APPROVED', 'PARTIALLY_PAID', 'PAYOUT_FAILED') OR src."reserved_minor" <> 0 THEN
        RAISE EXCEPTION 'only an approved remainder with no live payout is carried'
            USING ERRCODE = 'check_violation';
    END IF;
    IF dst."status" <> 'DRAFT' OR dst."created_txid" <> txid_current()
       OR dst."period_end" <= src."period_end" THEN
        RAISE EXCEPTION 'a remainder is carried into a later statement while it is built'
            USING ERRCODE = 'check_violation';
    END IF;
    remainder := CASE WHEN src."net_minor" >= 0 THEN src."payable_minor" - src."paid_minor"
                      ELSE -(src."receivable_minor" - src."collected_minor") END;
    IF NEW."amount_minor" <> remainder THEN
        RAISE EXCEPTION 'a carry equals the source''s whole remainder' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "settlement_carries_guard" BEFORE INSERT OR UPDATE OR DELETE ON "settlement_carries"
    FOR EACH ROW EXECUTE FUNCTION "settlement_carries_guard"();

-- ── Runtime role (ADR-0007): default privileges grant all four, so take back what is not needed. ─
REVOKE DELETE, TRUNCATE ON "settlement_runs", "settlement_statements" FROM app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON "settlement_statement_lines" FROM app_runtime;
REVOKE UPDATE, TRUNCATE ON "settlement_entry_claims", "settlement_carries" FROM app_runtime;
