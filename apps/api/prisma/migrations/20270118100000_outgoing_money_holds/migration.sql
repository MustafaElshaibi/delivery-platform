-- Hold on outgoing provider money (T-PAYMENT-008, ADR-0043). A refund or payout leaves through a
-- provider only while the database's identity is confirmed and no manual hold is active. The rows
-- here are facts: they are never deleted, and a release or a confirmation needs a second person.

-- CreateTable
CREATE TABLE "outgoing_money_release_proposals" (
    "id" UUID NOT NULL,
    "identity" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "proposed_by" UUID NOT NULL,
    "proposed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decision" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,

    CONSTRAINT "outgoing_money_release_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outgoing_money_holds" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "placed_by" UUID NOT NULL,
    "placed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "release_proposal_id" UUID,
    "release_proposed_by" UUID,
    "release_proposed_at" TIMESTAMPTZ(3),
    "release_evidence" TEXT,
    "released_by" UUID,
    "released_at" TIMESTAMPTZ(3),
    "confirmed_identity" TEXT,

    CONSTRAINT "outgoing_money_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "confirmed_database_identities" (
    "id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "identity" TEXT NOT NULL,
    "proposal_id" UUID NOT NULL,
    "confirmed_by" UUID NOT NULL,
    "confirmed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "confirmed_database_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_payout_held_sends" (
    "payout_id" UUID NOT NULL,
    "held_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_payout_held_sends_pkey" PRIMARY KEY ("payout_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "confirmed_database_identities_seq_key" ON "confirmed_database_identities"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "confirmed_database_identities_proposal_id_key" ON "confirmed_database_identities"("proposal_id");

-- AddForeignKey
ALTER TABLE "outgoing_money_holds" ADD CONSTRAINT "outgoing_money_holds_release_proposal_id_fkey" FOREIGN KEY ("release_proposal_id") REFERENCES "outgoing_money_release_proposals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "confirmed_database_identities" ADD CONSTRAINT "confirmed_database_identities_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "outgoing_money_release_proposals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settlement_payout_held_sends" ADD CONSTRAINT "settlement_payout_held_sends_payout_id_fkey" FOREIGN KEY ("payout_id") REFERENCES "settlement_payouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written (T-PAYMENT-008) ─────────────────────────────────────────────

ALTER TABLE "outgoing_money_release_proposals"
    ADD CONSTRAINT "outgoing_money_release_proposals_values_check" CHECK (
        char_length(btrim("evidence")) >= 20 AND char_length("evidence") <= 2000
        AND ("decision" IS NULL OR "decision" IN ('APPROVED', 'REJECTED', 'SUPERSEDED'))
        AND ("decision" IS NULL) = ("decided_by" IS NULL)
        AND ("decision" IS NULL) = ("decided_at" IS NULL)
        AND ("decision_note" IS NULL OR char_length("decision_note") BETWEEN 3 AND 500)),
    ADD CONSTRAINT "outgoing_money_release_proposals_four_eyes_check" CHECK (
        "decision" IS NULL OR "decision" = 'SUPERSEDED' OR "decided_by" <> "proposed_by");

-- One release is pending at a time.
CREATE UNIQUE INDEX "outgoing_money_release_proposals_one_pending"
    ON "outgoing_money_release_proposals" (("decision" IS NULL)) WHERE "decision" IS NULL;

ALTER TABLE "outgoing_money_holds"
    ADD CONSTRAINT "outgoing_money_holds_values_check" CHECK (
        "kind" IN ('MANUAL', 'DATABASE_IDENTITY')
        AND char_length("reason") BETWEEN 3 AND 500),
    -- A release needs a proposal, and the person releasing is not the person proposing.
    ADD CONSTRAINT "outgoing_money_holds_release_check" CHECK (
        ("released_at" IS NULL AND "released_by" IS NULL AND "release_proposal_id" IS NULL
            AND "release_proposed_by" IS NULL AND "release_proposed_at" IS NULL
            AND "release_evidence" IS NULL AND "confirmed_identity" IS NULL)
        OR ("released_at" IS NOT NULL AND "released_by" IS NOT NULL
            AND "release_proposal_id" IS NOT NULL AND "release_proposed_by" IS NOT NULL
            AND "release_proposed_at" IS NOT NULL AND "release_evidence" IS NOT NULL
            AND "confirmed_identity" IS NOT NULL AND "released_by" <> "release_proposed_by"));

CREATE UNIQUE INDEX "outgoing_money_holds_one_manual"
    ON "outgoing_money_holds" ("kind") WHERE "kind" = 'MANUAL' AND "released_at" IS NULL;

-- ── Guards. Triggers fire for every role, the table owner included. ─────────
CREATE FUNCTION "outgoing_money_append_only"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only (% not allowed)', TG_TABLE_NAME, TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE FUNCTION "outgoing_money_release_proposals_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."decision" IS NOT NULL THEN
            RAISE EXCEPTION 'a release proposal starts undecided' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'release proposals are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."decision" IS NOT NULL
        OR (to_jsonb(NEW) - ARRAY['decision', 'decided_by', 'decided_at', 'decision_note'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['decision', 'decided_by', 'decided_at', 'decision_note']) THEN
        RAISE EXCEPTION 'a release proposal is decided once, and its facts never change'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "outgoing_money_release_proposals_guard"
    BEFORE INSERT OR UPDATE OR DELETE ON "outgoing_money_release_proposals"
    FOR EACH ROW EXECUTE FUNCTION "outgoing_money_release_proposals_guard"();

CREATE FUNCTION "outgoing_money_holds_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    release text[] := ARRAY['release_proposal_id', 'release_proposed_by', 'release_proposed_at',
                            'release_evidence', 'released_by', 'released_at', 'confirmed_identity'];
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."released_at" IS NOT NULL THEN
            RAISE EXCEPTION 'a hold starts active' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'holds are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."released_at" IS NOT NULL OR NEW."released_at" IS NULL
        OR (to_jsonb(NEW) - release) IS DISTINCT FROM (to_jsonb(OLD) - release) THEN
        RAISE EXCEPTION 'a hold changes only by being released, once' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "outgoing_money_release_proposals" p
         WHERE p."id" = NEW."release_proposal_id" AND p."decision" = 'APPROVED'
           AND p."decided_by" = NEW."released_by" AND p."proposed_by" = NEW."release_proposed_by"
           AND p."identity" = NEW."confirmed_identity") THEN
        RAISE EXCEPTION 'a hold is released only by an approved proposal'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "outgoing_money_holds_guard" BEFORE INSERT OR UPDATE OR DELETE ON "outgoing_money_holds"
    FOR EACH ROW EXECUTE FUNCTION "outgoing_money_holds_guard"();

CREATE FUNCTION "confirmed_database_identities_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "outgoing_money_release_proposals" p
         WHERE p."id" = NEW."proposal_id" AND p."decision" = 'APPROVED'
           AND p."identity" = NEW."identity" AND p."decided_by" = NEW."confirmed_by") THEN
        RAISE EXCEPTION 'an identity is confirmed only by an approved proposal'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "confirmed_database_identities_guard" BEFORE INSERT ON "confirmed_database_identities"
    FOR EACH ROW EXECUTE FUNCTION "confirmed_database_identities_guard"();
CREATE TRIGGER "confirmed_database_identities_append_only"
    BEFORE UPDATE OR DELETE ON "confirmed_database_identities"
    FOR EACH ROW EXECUTE FUNCTION "outgoing_money_append_only"();

CREATE TRIGGER "confirmed_database_identities_no_truncate" BEFORE TRUNCATE ON "confirmed_database_identities"
    FOR EACH STATEMENT EXECUTE FUNCTION "outgoing_money_append_only"();
CREATE TRIGGER "outgoing_money_holds_no_truncate" BEFORE TRUNCATE ON "outgoing_money_holds"
    FOR EACH STATEMENT EXECUTE FUNCTION "outgoing_money_append_only"();
CREATE TRIGGER "outgoing_money_release_proposals_no_truncate" BEFORE TRUNCATE ON "outgoing_money_release_proposals"
    FOR EACH STATEMENT EXECUTE FUNCTION "outgoing_money_append_only"();

REVOKE DELETE, TRUNCATE ON "outgoing_money_holds" FROM app_runtime;
REVOKE DELETE, TRUNCATE ON "outgoing_money_release_proposals" FROM app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON "confirmed_database_identities" FROM app_runtime;
