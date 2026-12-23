-- T-CATALOG-005 (D-069, D-072): a product that needs a prescription may be listed, never ordered.
-- A constant default adds the column without rewriting the table.
ALTER TABLE "products" ADD COLUMN "requires_prescription" BOOLEAN NOT NULL DEFAULT false;

-- ── Hand-written ────────────────────────────────────────────────────────────
-- Backstop behind the application's check: no order line may name a marked product. FOR SHARE
-- waits for a mark that is being committed. Only inserts are checked: orders already placed, and
-- their history, are never touched.
CREATE FUNCTION "order_items_prescription_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    marked BOOLEAN;
BEGIN
    SELECT "requires_prescription" INTO marked
      FROM "products" WHERE "id" = NEW."product_id" FOR SHARE;
    IF marked THEN
        RAISE EXCEPTION 'a product that needs a prescription cannot be ordered'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "order_items_prescription_guard" BEFORE INSERT ON "order_items"
    FOR EACH ROW EXECUTE FUNCTION "order_items_prescription_guard"();
