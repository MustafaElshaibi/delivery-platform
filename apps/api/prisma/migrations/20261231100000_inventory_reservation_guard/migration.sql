-- Status guard for stock reservations (order-lifecycle §4, T-REQ-003 gap 3). Same idea as
-- "orders_guard": a bug can never reopen a closed reservation or take an unapproved edge.
-- ACTIVE → COMMITTED | RELEASED | EXPIRED | WRITTEN_OFF; those four are terminal and frozen.
CREATE FUNCTION "inventory_reservations_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'reservations are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'ACTIVE' THEN
            RAISE EXCEPTION 'a reservation starts ACTIVE, not %', NEW."status"
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."id" <> OLD."id" OR NEW."order_id" <> OLD."order_id"
       OR NEW."item_id" <> OLD."item_id" OR NEW."created_at" <> OLD."created_at" THEN
        RAISE EXCEPTION 'reservation identity is immutable' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."status" <> 'ACTIVE' THEN
        IF NEW IS DISTINCT FROM OLD THEN
            RAISE EXCEPTION 'reservation % is final', OLD."status" USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    -- Only a partial release (D-015) changes the quantity, and only downwards.
    IF NEW."quantity" > OLD."quantity" THEN
        RAISE EXCEPTION 'a reservation cannot grow' USING ERRCODE = 'check_violation';
    END IF;
    -- EXPIRED is only for an unpaid order whose payment deadline passed (database clock). The
    -- deadline is read from OLD because closing a reservation clears it.
    IF NEW."status" = 'EXPIRED'
       AND (OLD."expires_at" IS NULL OR OLD."expires_at" > now()) THEN
        RAISE EXCEPTION 'reservation has no passed deadline' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "inventory_reservations_guard"
    BEFORE INSERT OR UPDATE OR DELETE ON "inventory_reservations"
    FOR EACH ROW EXECUTE FUNCTION "inventory_reservations_guard"();

REVOKE DELETE, TRUNCATE ON "inventory_reservations" FROM app_runtime;
