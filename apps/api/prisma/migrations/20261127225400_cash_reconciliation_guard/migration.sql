-- Daily reconciliation records get their own append-only guard (the previous migration reused the
-- handover one, whose message names handovers). T-SETTLEMENT-003.
CREATE FUNCTION "courier_cash_reconciliations_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'cash reconciliation records are append-only (%)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER "courier_cash_reconciliations_immutable" ON "courier_cash_reconciliations";
CREATE TRIGGER "courier_cash_reconciliations_immutable" BEFORE UPDATE OR DELETE ON "courier_cash_reconciliations"
    FOR EACH ROW EXECUTE FUNCTION "courier_cash_reconciliations_immutable"();
CREATE TRIGGER "courier_cash_reconciliations_no_truncate" BEFORE TRUNCATE ON "courier_cash_reconciliations"
    FOR EACH STATEMENT EXECUTE FUNCTION "courier_cash_reconciliations_immutable"();
