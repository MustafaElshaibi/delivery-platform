-- The review CHECK let a PROPOSED or RESOLVED row lose its reason: length(trim(NULL)) is NULL, and
-- a CHECK that evaluates to NULL passes. Reasons are now required explicitly. T-SETTLEMENT-003.
ALTER TABLE "cash_discrepancies" DROP CONSTRAINT "cash_discrepancies_review_check";
ALTER TABLE "cash_discrepancies"
    ADD CONSTRAINT "cash_discrepancies_review_check" CHECK (
        ("status" = 'OPEN'
            AND "proposed_resolution" IS NULL AND "proposal_reason" IS NULL
            AND "proposed_by" IS NULL AND "proposed_at" IS NULL
            AND "resolution" IS NULL AND "resolved_by" IS NULL)
        OR ("status" = 'PROPOSED'
            AND "proposed_resolution" IS NOT NULL
            AND "proposal_reason" IS NOT NULL AND length(trim("proposal_reason")) >= 3
            AND "proposed_by" IS NOT NULL AND "proposed_at" IS NOT NULL
            AND "resolution" IS NULL AND "resolved_by" IS NULL)
        OR ("status" = 'RESOLVED'
            AND "proposed_resolution" IS NOT NULL
            AND "proposal_reason" IS NOT NULL AND length(trim("proposal_reason")) >= 3
            AND "proposed_by" IS NOT NULL AND "proposed_at" IS NOT NULL
            AND "resolution" IS NOT NULL AND "resolution" = "proposed_resolution"
            AND "resolved_by" IS NOT NULL AND "resolved_by" <> "proposed_by"));
