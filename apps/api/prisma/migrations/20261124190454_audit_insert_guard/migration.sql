-- Audit rows always carry the database time of insertion. Without this, the runtime role could
-- insert back-dated rows (forging history, or creating rows old enough to be purged).
CREATE FUNCTION "audit_logs_stamp"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    NEW.occurred_at := now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER "audit_logs_stamp_occurred_at"
    BEFORE INSERT ON "audit_logs"
    FOR EACH ROW EXECUTE FUNCTION "audit_logs_stamp"();
