-- T-DELIVERY-013 (D-025 as updated in session 28): each confirmation fixes how many codes the
-- customer may get. Existing rows get 10 (the old behaviour had no limit; the most issued so far
-- is far below) through the column default, so no UPDATE runs against final rows (the guard
-- trigger forbids it). The default is then dropped: the application always sets the snapshot.
ALTER TABLE "delivery_confirmations" ADD COLUMN "max_issues" INTEGER NOT NULL DEFAULT 10;
ALTER TABLE "delivery_confirmations" ALTER COLUMN "max_issues" DROP DEFAULT;

ALTER TABLE "delivery_confirmations"
    ADD CONSTRAINT "delivery_confirmations_issue_limit_check" CHECK (
        "max_issues" BETWEEN 1 AND 10 AND "issue_count" <= "max_issues");

-- The limit is a snapshot like the other limits: it never changes once written.
CREATE OR REPLACE FUNCTION "delivery_confirmations_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status" IN ('CONFIRMED', 'SUPERSEDED') THEN
        RAISE EXCEPTION 'a % delivery confirmation is final', OLD."status"
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."delivery_id" IS DISTINCT FROM OLD."delivery_id"
        OR NEW."assignment_id" IS DISTINCT FROM OLD."assignment_id"
        OR NEW."customer_id" IS DISTINCT FROM OLD."customer_id"
        OR NEW."max_attempts" IS DISTINCT FROM OLD."max_attempts"
        OR NEW."validity_minutes" IS DISTINCT FROM OLD."validity_minutes"
        OR NEW."max_issues" IS DISTINCT FROM OLD."max_issues"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
        OR NEW."attempts" < OLD."attempts"
        OR NEW."issue_count" < OLD."issue_count" THEN
        RAISE EXCEPTION 'delivery confirmation bindings and counters cannot be rewound'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
