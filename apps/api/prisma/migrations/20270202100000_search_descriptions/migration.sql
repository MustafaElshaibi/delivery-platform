-- T-CATALOG-006: search across stores also reads product descriptions. A search may take one word
-- from the name and another from the description, so one column holds both; "search_text" (names
-- only) stays, to list name matches first.
--
-- Rewrites "products" and builds one index while the table is locked. The old index goes first,
-- so it is not rebuilt: every product a search asks for now goes through the new one.
DROP INDEX "products_search_trgm_idx";

ALTER TABLE "products" ADD COLUMN "search_details" text
    GENERATED ALWAYS AS ("search_normalize"(
        "name" || ' ' || COALESCE("name_ar", '') || ' ' || COALESCE("description", ''))) STORED;

CREATE INDEX "products_search_trgm_idx" ON "products"
    USING GIN ("search_details" extensions.gin_trgm_ops) WHERE "deleted_at" IS NULL;
