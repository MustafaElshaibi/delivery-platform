-- T-ORDER-014: the order keeps who sold it. Store and merchant names can be edited later, and a
-- receipt must show the names as they were when the order was placed.
ALTER TABLE "orders"
    ADD COLUMN "seller_store_name" text,
    ADD COLUMN "seller_store_name_ar" text,
    ADD COLUMN "seller_merchant_name" text,
    ADD COLUMN "seller_merchant_name_ar" text;

-- Orders placed before this migration take the names as they are now (the earlier names were
-- never kept). The snapshot guard rejects any change to these columns, so it is off only for this
-- one statement, inside the migration's transaction.
ALTER TABLE "orders" DISABLE TRIGGER "orders_guard";

UPDATE "orders" o
   SET "seller_store_name" = s."name",
       "seller_store_name_ar" = s."name_ar",
       "seller_merchant_name" = m."name",
       "seller_merchant_name_ar" = m."name_ar"
  FROM "stores" s
  JOIN "merchants" m ON m."id" = s."merchant_id"
 WHERE s."id" = o."store_id";

ALTER TABLE "orders" ENABLE TRIGGER "orders_guard";

ALTER TABLE "orders"
    ALTER COLUMN "seller_store_name" SET NOT NULL,
    ALTER COLUMN "seller_merchant_name" SET NOT NULL,
    ADD CONSTRAINT "orders_seller_names_check" CHECK (
        length("seller_store_name") > 0 AND length("seller_merchant_name") > 0
        AND ("seller_store_name_ar" IS NULL OR length("seller_store_name_ar") > 0)
        AND ("seller_merchant_name_ar" IS NULL OR length("seller_merchant_name_ar") > 0));
