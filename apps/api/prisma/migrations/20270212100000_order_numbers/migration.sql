-- T-ORDER-015 (D-078, ADR-0050): every order has a short number that people can read out.
--
-- The number is a sequence value passed through a one-to-one scramble onto 10000000..99999999:
-- two orders can never get the same number, so placing an order never retries or fails on a
-- clash, and two numbers say nothing about how many orders came between them. It is a reference,
-- not a secret (it grants no access) and not a tax invoice number (D-077).

-- 90,000,000 numbers. When they run out, orders stop being accepted rather than repeat one.
CREATE SEQUENCE "order_number_seq" AS bigint MINVALUE 0 START 0 MAXVALUE 89999999 NO CYCLE;

-- A Feistel network over (0..8999, 0..9999). Each round adds to one half a value derived from the
-- other half, so every round, and therefore the whole function, can be undone: it is one-to-one.
-- The key is made here, once for each database, and lives only in the function body: reading this
-- file does not tell anyone which order got which number. The function must never be replaced,
-- or new numbers could repeat old ones.
DO $do$
BEGIN
    EXECUTE format($create$
        CREATE FUNCTION "order_number_of"(n bigint) RETURNS integer
            LANGUAGE plpgsql IMMUTABLE STRICT AS $fn$
        DECLARE
            key CONSTANT text := %L;
            l bigint := n / 10000;
            r bigint := n %% 10000;
            h bigint;
        BEGIN
            IF n < 0 OR n > 89999999 THEN
                RAISE EXCEPTION 'order number input out of range';
            END IF;
            FOR round IN 1..6 LOOP
                h := ('x' || substr(md5(key || ':' || round || ':' ||
                        CASE WHEN round %% 2 = 1 THEN r ELSE l END), 1, 7))::bit(28)::integer;
                IF round %% 2 = 1 THEN
                    l := (l + h) %% 9000;
                ELSE
                    r := (r + h) %% 10000;
                END IF;
            END LOOP;
            RETURN (10000000 + l * 10000 + r)::integer;
        END;
        $fn$
    $create$, gen_random_uuid()::text);
END;
$do$;

CREATE FUNCTION "next_order_number"() RETURNS integer
    LANGUAGE sql VOLATILE AS $$ SELECT "order_number_of"(nextval('order_number_seq')) $$;

-- A volatile default is evaluated for every existing row while the table is rewritten, so orders
-- placed before this migration get their number here and the column is required from the start.
-- The rewrite runs no row trigger, and "orders_guard" rejects any later change of the number
-- (it is not one of the columns that guard lets change).
ALTER TABLE "orders"
    ADD COLUMN "order_number" integer NOT NULL DEFAULT "next_order_number"();

ALTER TABLE "orders"
    ADD CONSTRAINT "orders_order_number_check" CHECK ("order_number" BETWEEN 10000000 AND 99999999);

CREATE UNIQUE INDEX "orders_order_number_key" ON "orders" ("order_number");
