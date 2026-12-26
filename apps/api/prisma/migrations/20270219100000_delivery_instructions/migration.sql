-- T-ORDER-017: what the courier should do at the door, chosen at checkout. The constant default
-- fills existing orders without rewriting the table. "orders_guard" lets only listed columns
-- change, so an order keeps the instructions it was placed with.
CREATE TYPE "DeliveryInstruction" AS ENUM ('CALL_ON_ARRIVAL', 'DO_NOT_RING');

ALTER TABLE "orders"
    ADD COLUMN "delivery_instructions" "DeliveryInstruction"[] NOT NULL
        DEFAULT ARRAY[]::"DeliveryInstruction"[];
