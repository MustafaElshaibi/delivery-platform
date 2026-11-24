-- CreateEnum
CREATE TYPE "LedgerOwnerType" AS ENUM ('PLATFORM', 'MERCHANT', 'COURIER', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "LedgerSide" AS ENUM ('DEBIT', 'CREDIT');

-- CreateTable
CREATE TABLE "ledger_accounts" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "owner_type" "LedgerOwnerType" NOT NULL,
    "owner_id" UUID,
    "currency" CHAR(3) NOT NULL,
    "normal_side" "LedgerSide" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_transactions" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "description" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "reverses_id" UUID,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_txid" BIGINT NOT NULL DEFAULT txid_current(),

    CONSTRAINT "ledger_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entries" (
    "id" UUID NOT NULL,
    "transaction_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "direction" "LedgerSide" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ledger_accounts_id_currency_key" ON "ledger_accounts"("id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_transactions_reverses_id_key" ON "ledger_transactions"("reverses_id");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_transactions_source_type_source_id_kind_key" ON "ledger_transactions"("source_type", "source_id", "kind");

-- CreateIndex
CREATE INDEX "ledger_entries_transaction_id_idx" ON "ledger_entries"("transaction_id");

-- CreateIndex
CREATE INDEX "ledger_entries_account_id_idx" ON "ledger_entries"("account_id");

-- AddForeignKey
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_reverses_id_fkey" FOREIGN KEY ("reverses_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_account_id_currency_fkey" FOREIGN KEY ("account_id", "currency") REFERENCES "ledger_accounts"("id", "currency") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Hand-written SQL: ledger invariants (D-013, ADR-0009) ──────────────────

ALTER TABLE "ledger_accounts"
    ADD CONSTRAINT "ledger_accounts_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    ADD CONSTRAINT "ledger_accounts_code_check" CHECK ("code" ~ '^[a-z][a-z0-9_.]{1,63}$'),
    -- Platform accounts have no owner; every other account belongs to exactly one party.
    ADD CONSTRAINT "ledger_accounts_owner_check"
        CHECK (("owner_type" = 'PLATFORM') = ("owner_id" IS NULL));

-- One account per (code, owner, currency); NULL owners (platform) compare equal.
CREATE UNIQUE INDEX "ledger_accounts_identity_key"
    ON "ledger_accounts" ("code", "owner_type", "owner_id", "currency") NULLS NOT DISTINCT;

ALTER TABLE "ledger_transactions"
    ADD CONSTRAINT "ledger_transactions_kind_check" CHECK (length("kind") BETWEEN 1 AND 100),
    ADD CONSTRAINT "ledger_transactions_source_check"
        CHECK (length("source_type") BETWEEN 1 AND 100 AND length("source_id") BETWEEN 1 AND 200),
    ADD CONSTRAINT "ledger_transactions_not_self_reversal_check" CHECK ("reverses_id" <> "id");

ALTER TABLE "ledger_entries"
    ADD CONSTRAINT "ledger_entries_amount_positive_check" CHECK ("amount_minor" > 0),
    ADD CONSTRAINT "ledger_entries_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');

-- Entries can only be added in the DB transaction that created their ledger transaction:
-- a committed transaction can never be extended (even with a balanced pair).
CREATE FUNCTION "ledger_entries_same_db_transaction"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    parent_txid bigint;
BEGIN
    SELECT created_txid INTO parent_txid FROM ledger_transactions WHERE id = NEW.transaction_id;
    IF parent_txid IS DISTINCT FROM txid_current() THEN
        RAISE EXCEPTION 'ledger transaction % is closed; post a new transaction instead', NEW.transaction_id
            USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ledger_entries_same_db_transaction"
    BEFORE INSERT ON "ledger_entries"
    FOR EACH ROW EXECUTE FUNCTION "ledger_entries_same_db_transaction"();

-- Checked at COMMIT: at least two entries, and debits = credits for every currency.
CREATE FUNCTION "ledger_transactions_balanced"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    entry_count integer;
    unbalanced text;
BEGIN
    SELECT count(*) INTO entry_count FROM ledger_entries WHERE transaction_id = NEW.id;
    IF entry_count < 2 THEN
        RAISE EXCEPTION 'ledger transaction % needs at least two entries (has %)', NEW.id, entry_count
            USING ERRCODE = 'check_violation';
    END IF;
    SELECT string_agg(currency, ', ') INTO unbalanced
      FROM (SELECT currency
              FROM ledger_entries
             WHERE transaction_id = NEW.id
             GROUP BY currency
            HAVING sum(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE 0 END)
                <> sum(CASE WHEN direction = 'CREDIT' THEN amount_minor ELSE 0 END)) AS u;
    IF unbalanced IS NOT NULL THEN
        RAISE EXCEPTION 'ledger transaction % is not balanced for %', NEW.id, unbalanced
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "ledger_transactions_balanced"
    AFTER INSERT ON "ledger_transactions"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "ledger_transactions_balanced"();

-- A reversal cannot itself be reversed (re-post the original business event instead).
CREATE FUNCTION "ledger_transactions_reversal_target"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.reverses_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM ledger_transactions WHERE id = NEW.reverses_id AND reverses_id IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'a reversal transaction cannot be reversed'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ledger_transactions_reversal_target"
    BEFORE INSERT ON "ledger_transactions"
    FOR EACH ROW EXECUTE FUNCTION "ledger_transactions_reversal_target"();

-- Immutability: defence in depth on top of the privilege revocation below.
CREATE FUNCTION "ledger_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ledger records are immutable (% on %); post a reversal instead', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "ledger_accounts_immutable" BEFORE UPDATE OR DELETE ON "ledger_accounts"
    FOR EACH ROW EXECUTE FUNCTION "ledger_immutable"();
CREATE TRIGGER "ledger_transactions_immutable" BEFORE UPDATE OR DELETE ON "ledger_transactions"
    FOR EACH ROW EXECUTE FUNCTION "ledger_immutable"();
CREATE TRIGGER "ledger_entries_immutable" BEFORE UPDATE OR DELETE ON "ledger_entries"
    FOR EACH ROW EXECUTE FUNCTION "ledger_immutable"();
CREATE TRIGGER "ledger_accounts_no_truncate" BEFORE TRUNCATE ON "ledger_accounts"
    FOR EACH STATEMENT EXECUTE FUNCTION "ledger_immutable"();
CREATE TRIGGER "ledger_transactions_no_truncate" BEFORE TRUNCATE ON "ledger_transactions"
    FOR EACH STATEMENT EXECUTE FUNCTION "ledger_immutable"();
CREATE TRIGGER "ledger_entries_no_truncate" BEFORE TRUNCATE ON "ledger_entries"
    FOR EACH STATEMENT EXECUTE FUNCTION "ledger_immutable"();

-- The runtime role may only read and append (default privileges granted full DML, ADR-0007).
REVOKE UPDATE, DELETE, TRUNCATE ON "ledger_accounts", "ledger_transactions", "ledger_entries" FROM app_runtime;
