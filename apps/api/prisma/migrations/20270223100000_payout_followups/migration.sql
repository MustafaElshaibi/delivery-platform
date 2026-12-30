-- T-SETTLEMENT-007: a payout destination can be marked for re-verification after a bank return
-- (D-052, open: only when the policy `settlement.destination_after_return` is on), and payout
-- providers get an account whose webhook secret can be rotated with a bounded overlap.
-- Expand only. No applied migration is edited; the destination guard function is replaced.

-- AlterTable
ALTER TABLE "payout_destinations" ADD COLUMN     "reverification_payout_id" UUID,
ADD COLUMN     "reverification_required_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "payout_provider_accounts" (
    "id" UUID NOT NULL,
    "provider_key" TEXT NOT NULL,
    "encrypted_webhook_secret" TEXT NOT NULL,
    "encrypted_previous_webhook_secret" TEXT,
    "previous_secret_expires_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "rotated_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payout_provider_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payout_provider_accounts_provider_key_key" ON "payout_provider_accounts"("provider_key");

-- AddForeignKey
ALTER TABLE "payout_destinations" ADD CONSTRAINT "payout_destinations_reverification_payout_id_fkey" FOREIGN KEY ("reverification_payout_id") REFERENCES "settlement_payouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Payout destinations ─────────────────────────────────────────────────────────────────────────
ALTER TABLE "payout_destinations" DROP CONSTRAINT "payout_destinations_values_check";
ALTER TABLE "payout_destinations"
    ADD CONSTRAINT "payout_destinations_values_check" CHECK (
        "party_type" IN ('MERCHANT', 'COURIER')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "method" IN ('BANK_TRANSFER', 'CASH', 'PROVIDER')
        AND "status" IN ('PENDING_VERIFICATION', 'VERIFIED', 'REVERIFICATION_REQUIRED',
            'REJECTED', 'RETIRED')
        AND "version" >= 1
        AND "encrypted_details" ~ '^(v1|v2\.[0-9a-f]{16})\.');

ALTER TABLE "payout_destinations" DROP CONSTRAINT "payout_destinations_state_check";
ALTER TABLE "payout_destinations"
    ADD CONSTRAINT "payout_destinations_state_check" CHECK (
        ("verified_by" IS NULL) = ("verified_at" IS NULL)
        AND ("status" NOT IN ('VERIFIED', 'REVERIFICATION_REQUIRED') OR "verified_by" IS NOT NULL)
        AND ("status" <> 'PENDING_VERIFICATION' OR "verified_by" IS NULL)
        AND (("status" IN ('REJECTED', 'RETIRED')) = ("closed_by" IS NOT NULL))
        AND (("closed_by" IS NULL) = ("closed_at" IS NULL))
        -- The reason is there while re-verification is needed (and stays on a retired row).
        AND (("reverification_required_at" IS NULL) = ("reverification_payout_id" IS NULL))
        AND ("status" <> 'REVERIFICATION_REQUIRED' OR "reverification_required_at" IS NOT NULL)
        AND ("status" IN ('REVERIFICATION_REQUIRED', 'RETIRED')
             OR "reverification_required_at" IS NULL));

CREATE OR REPLACE FUNCTION "payout_destinations_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    allowed text[] := ARRAY['status'];
    lifecycle text[] := ARRAY['status', 'verified_by', 'verified_at', 'closed_by', 'closed_at',
        'close_reason', 'reverification_required_at', 'reverification_payout_id'];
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

    -- Whatever the step, only the lifecycle columns ever change.
    IF (to_jsonb(NEW) - lifecycle) IS DISTINCT FROM (to_jsonb(OLD) - lifecycle) THEN
        RAISE EXCEPTION 'payout destination details are immutable; propose a new version'
            USING ERRCODE = 'check_violation';
    END IF;

    IF OLD."status" = 'PENDING_VERIFICATION' AND NEW."status" = 'VERIFIED' THEN
        allowed := allowed || ARRAY['verified_by', 'verified_at'];
    ELSIF OLD."status" = 'PENDING_VERIFICATION' AND NEW."status" IN ('REJECTED', 'RETIRED') THEN
        allowed := allowed || ARRAY['closed_by', 'closed_at', 'close_reason'];
    ELSIF OLD."status" IN ('VERIFIED', 'REVERIFICATION_REQUIRED') AND NEW."status" = 'RETIRED' THEN
        allowed := allowed || ARRAY['closed_by', 'closed_at', 'close_reason'];
    ELSIF OLD."status" = 'VERIFIED' AND NEW."status" = 'REVERIFICATION_REQUIRED' THEN
        allowed := allowed || ARRAY['reverification_required_at', 'reverification_payout_id'];
        -- The reason is a returned payout of this party in this market.
        IF NOT EXISTS (
            SELECT 1 FROM "settlement_payouts" p
             WHERE p."id" = NEW."reverification_payout_id" AND p."status" = 'RETURNED'
               AND p."party_type" = NEW."party_type" AND p."party_id" = NEW."party_id"
               AND p."market_id" = NEW."market_id") THEN
            RAISE EXCEPTION 're-verification follows a returned payout of this party'
                USING ERRCODE = 'check_violation';
        END IF;
    ELSIF OLD."status" = 'REVERIFICATION_REQUIRED' AND NEW."status" = 'VERIFIED' THEN
        -- A new verification by the same rules; the earlier one stays in the audit log.
        allowed := allowed || ARRAY['verified_by', 'verified_at',
            'reverification_required_at', 'reverification_payout_id'];
        IF NEW."verified_at" IS NOT DISTINCT FROM OLD."verified_at" THEN
            RAISE EXCEPTION 're-verification records a new verification'
                USING ERRCODE = 'check_violation';
        END IF;
    ELSE
        RAISE EXCEPTION 'destination transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
        RAISE EXCEPTION 'this step of a destination does not change those columns'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

-- ── Payout provider accounts ────────────────────────────────────────────────────────────────────
ALTER TABLE "payout_provider_accounts"
    ADD CONSTRAINT "payout_provider_accounts_values_check" CHECK (
        "provider_key" ~ '^[a-z0-9][a-z0-9-]{1,31}$'
        AND "version" >= 1
        -- Only sealed values: a plaintext secret can never be stored.
        AND "encrypted_webhook_secret" ~ '^v2\.[0-9a-f]{16}\.'
        AND ("encrypted_previous_webhook_secret" IS NULL
             OR "encrypted_previous_webhook_secret" ~ '^v2\.[0-9a-f]{16}\.')),
    -- The overlap is bounded: a previous secret always has an end, at most 7 days after rotation.
    ADD CONSTRAINT "payout_provider_accounts_overlap_check" CHECK (
        ("encrypted_previous_webhook_secret" IS NULL) = ("previous_secret_expires_at" IS NULL)
        AND ("previous_secret_expires_at" IS NULL
             OR "previous_secret_expires_at" <= "rotated_at" + interval '7 days'));

-- The runtime role never removes an account: without its row the environment's secret would sign again.
REVOKE DELETE, TRUNCATE ON "payout_provider_accounts" FROM app_runtime;
