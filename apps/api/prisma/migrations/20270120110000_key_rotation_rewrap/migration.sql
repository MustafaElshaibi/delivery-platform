-- Encryption key rotation (ASVS V11.2.2, docs/runbooks/key-rotation.md). Payout destination
-- details stay immutable; the one new exception is re-encrypting them under another key.
-- No data changes here. The trigger itself is unchanged and keeps using this function.
-- Expand only: values in the old format stay valid. The previous release keeps working only until
-- the first value in the new format is written: it cannot read `v2`.
CREATE OR REPLACE FUNCTION "payout_destinations_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'payout destinations are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PENDING_VERIFICATION' THEN
            RAISE EXCEPTION 'a payout destination starts unverified' USING ERRCODE = 'check_violation';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "markets" m
                        WHERE m."id" = NEW."market_id" AND m."currency_code" = NEW."currency") THEN
            RAISE EXCEPTION 'destination currency must be its market''s currency'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    -- Key rotation (ASVS V11.2.2): the same details under another key. Only the ciphertext may
    -- change, only to a value with another key id, and only inside a transaction that says so.
    -- The database cannot prove the two plaintexts are equal; the application writes what it read.
    IF current_setting('dp.key_rotation', true) = 'on'
       AND NEW."encrypted_details" IS DISTINCT FROM OLD."encrypted_details"
       AND (to_jsonb(NEW) - 'encrypted_details') = (to_jsonb(OLD) - 'encrypted_details') THEN
        IF NEW."encrypted_details" !~ '^v2\.[0-9a-f]{16}\.'
           OR split_part(NEW."encrypted_details", '.', 2) = split_part(OLD."encrypted_details", '.', 2) THEN
            RAISE EXCEPTION 'a re-encryption names another key' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'verified_by', 'verified_at', 'closed_by', 'closed_at', 'close_reason'])
       IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['status', 'verified_by', 'verified_at', 'closed_by', 'closed_at', 'close_reason']) THEN
        RAISE EXCEPTION 'payout destination details are immutable; propose a new version'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NOT ((OLD."status" = 'PENDING_VERIFICATION' AND NEW."status" IN ('VERIFIED', 'REJECTED', 'RETIRED'))
         OR (OLD."status" = 'VERIFIED' AND NEW."status" = 'RETIRED')) THEN
        RAISE EXCEPTION 'destination transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."verified_by" IS NOT NULL
       AND (NEW."verified_by", NEW."verified_at") IS DISTINCT FROM (OLD."verified_by", OLD."verified_at") THEN
        RAISE EXCEPTION 'a verification is never rewritten' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

-- New values carry a key id: `v2.<key id>.…`.
ALTER TABLE "payout_destinations" DROP CONSTRAINT "payout_destinations_values_check";
ALTER TABLE "payout_destinations"
    ADD CONSTRAINT "payout_destinations_values_check" CHECK (
        "party_type" IN ('MERCHANT', 'COURIER')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "method" IN ('BANK_TRANSFER', 'CASH', 'PROVIDER')
        AND "status" IN ('PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'RETIRED')
        AND "version" >= 1
        AND "encrypted_details" ~ '^(v1|v2\.[0-9a-f]{16})\.');
