-- T-CATALOG-006: search across stores and products. pg_trgm is in schema "extensions"
-- (20261213100000).

-- One spelling for stored names and for what the customer types: compatibility forms composed
-- (NFKC), lower case; diacritics, tatweel and invisible marks removed; alef forms to alef; alef
-- maqsura and hamza on yaa to yaa; hamza on waw to waw; taa marbuta to haa; Persian keheh and yeh
-- to kaf and yaa; Arabic-Indic digits to ASCII; spaces collapsed. It fills the stored
-- columns below: after changing it, rewrite them (SET EXPRESSION) in the same migration.
CREATE FUNCTION "search_normalize"(input text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT btrim(regexp_replace(
        translate(
            regexp_replace(
                lower(normalize(input, NFKC)),
                '[\u00AD\u0610-\u061A\u061C\u0640\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7\u06E8\u06EA-\u06ED\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]',
                '', 'g'),
            U&'\0623\0625\0622\0671\0649\06CC\0626\0624\0629\06A9\0660\0661\0662\0663\0664\0665\0666\0667\0668\0669\06F0\06F1\06F2\06F3\06F4\06F5\06F6\06F7\06F8\06F9',
            U&'\0627\0627\0627\0627\064A\064A\064A\0648\0647\064301234567890123456789'),
        '\s+', ' ', 'g'))
$$;

-- The spelling is stored with the row: a text of fewer than three letters cannot use the trigram
-- index, and running the function over every product at each search takes seconds at 100,000.
-- Adding a stored column rewrites the table (both are small today).
ALTER TABLE "stores" ADD COLUMN "search_text" text
    GENERATED ALWAYS AS ("search_normalize"("name" || ' ' || COALESCE("name_ar", ''))) STORED;
ALTER TABLE "products" ADD COLUMN "search_text" text
    GENERATED ALWAYS AS ("search_normalize"("name" || ' ' || COALESCE("name_ar", ''))) STORED;

CREATE INDEX "stores_search_trgm_idx" ON "stores"
    USING GIN ("search_text" extensions.gin_trgm_ops);
CREATE INDEX "products_search_trgm_idx" ON "products"
    USING GIN ("search_text" extensions.gin_trgm_ops) WHERE "deleted_at" IS NULL;
