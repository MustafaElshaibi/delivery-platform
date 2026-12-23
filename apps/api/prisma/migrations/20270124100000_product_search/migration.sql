-- Product search across branches (T-CATALOG-006).
-- One spelling for searching: lower case, Arabic hamza forms, final ya, ta marbuta and digits
-- folded, vowel marks and the stretching line removed (`translate` drops characters of its second
-- argument that have no counterpart in the third). Must stay equal to foldForSearch in
-- src/modules/catalog/domain/search-text.ts; the integration test compares the two.
CREATE FUNCTION search_fold(value text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$
    SELECT translate(
      lower(value),
      U&'\0623\0625\0622\0671\0649\06CC\0626\0624\0629\06A9\0660\0661\0662\0663\0664\0665\0666\0667\0668\0669' ||
      U&'\0640\0670\064B\064C\064D\064E\064F\0650\0651\0652\0653\0654\0655\0656\0657\0658\0659\065A\065B\065C\065D\065E\065F',
      U&'\0627\0627\0627\0627\064A\064A\064A\0648\0647\0643' || '0123456789'
    )
  $$;

-- Generated, so every write path keeps them right. Folding at search time took about 500 ms for
-- 30,000 products, reading the stored text about 11 ms. Adding them rewrites `products` once.
ALTER TABLE "products"
  ADD COLUMN "search_name" text
    GENERATED ALWAYS AS (search_fold(name || ' ' || coalesce(name_ar, ''))) STORED,
  ADD COLUMN "search_details" text
    GENERATED ALWAYS AS (search_fold(coalesce(description, ''))) STORED;
