-- Ledger guards (T-LEDGER-001 follow-up, ADR-0009).
-- 1. Account uniqueness in a form Prisma can model (it cannot see NULLS NOT DISTINCT and would
--    otherwise drop or rename the index in a later migration).
-- 2. created_txid can no longer be forged by the caller.
-- 3. The balance check also runs for every inserted entry, not only for a new transaction.

-- 1 ── Owned accounts: ordinary unique (declared in schema.prisma).
DROP INDEX "ledger_accounts_identity_key";
CREATE UNIQUE INDEX "ledger_accounts_code_owner_type_owner_id_currency_key"
    ON "ledger_accounts" ("code", "owner_type", "owner_id", "currency");
-- Platform accounts (owner_id IS NULL, enforced by ledger_accounts_owner_check): partial unique.
CREATE UNIQUE INDEX "ledger_accounts_platform_key"
    ON "ledger_accounts" ("code", "currency") WHERE "owner_id" IS NULL;

-- 2 ── Always stamp the creating DB transaction, whatever the INSERT supplied. Otherwise a
--      caller could set a future txid and append entries to the transaction later.
CREATE FUNCTION "ledger_transactions_stamp_txid"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    NEW.created_txid := txid_current();
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ledger_transactions_stamp_txid"
    BEFORE INSERT ON "ledger_transactions"
    FOR EACH ROW EXECUTE FUNCTION "ledger_transactions_stamp_txid"();

-- 3 ── One balance check shared by both deferred triggers.
CREATE FUNCTION "ledger_assert_balanced"(p_transaction_id uuid) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
    entry_count integer;
    unbalanced text;
BEGIN
    SELECT count(*) INTO entry_count FROM ledger_entries WHERE transaction_id = p_transaction_id;
    IF entry_count < 2 THEN
        RAISE EXCEPTION 'ledger transaction % needs at least two entries (has %)', p_transaction_id, entry_count
            USING ERRCODE = 'check_violation';
    END IF;
    SELECT string_agg(currency, ', ') INTO unbalanced
      FROM (SELECT currency
              FROM ledger_entries
             WHERE transaction_id = p_transaction_id
             GROUP BY currency
            HAVING sum(CASE WHEN direction = 'DEBIT' THEN amount_minor ELSE 0 END)
                <> sum(CASE WHEN direction = 'CREDIT' THEN amount_minor ELSE 0 END)) AS u;
    IF unbalanced IS NOT NULL THEN
        RAISE EXCEPTION 'ledger transaction % is not balanced for %', p_transaction_id, unbalanced
            USING ERRCODE = 'check_violation';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "ledger_transactions_balanced"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    PERFORM ledger_assert_balanced(NEW.id);
    RETURN NULL;
END;
$$;

CREATE FUNCTION "ledger_entries_balanced"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    PERFORM ledger_assert_balanced(NEW.transaction_id);
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "ledger_entries_balanced"
    AFTER INSERT ON "ledger_entries"
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION "ledger_entries_balanced"();
