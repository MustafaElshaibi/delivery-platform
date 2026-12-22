-- T-OPS-006: holds for rows tied to a market or an order.

-- A market can have no country (rows older than markets_country_required). Nothing then shows
-- that its rows are outside a held country, so any country hold on the category keeps them.
CREATE OR REPLACE FUNCTION "retention_hold_active"(p_category text, p_country text, p_market uuid, p_user uuid)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM retention_holds h
         WHERE h.released_at IS NULL
           AND (h.category IS NULL OR h.category = p_category)
           AND (h.scope = 'PLATFORM'
                OR (h.scope = 'COUNTRY'
                    AND (h.country_code = p_country OR (p_country IS NULL AND p_market IS NOT NULL)))
                OR (h.scope = 'MARKET' AND h.market_id = p_market)
                OR (h.scope = 'USER' AND h.user_id = p_user)))
$$;

-- For rows of other modules that belong to an order: its market, that market's country and its
-- customer are resolved here. An unknown order keeps the row.
CREATE FUNCTION "retention_hold_active_for_order"(p_category text, p_order uuid)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
        (SELECT retention_hold_active(p_category, m.country_code, o.market_id, o.customer_id)
           FROM orders o
           JOIN markets m ON m.id = o.market_id
          WHERE o.id = p_order),
        true)
$$;
