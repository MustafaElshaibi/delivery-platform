-- T-MOBILE-011 (D-070): the stores a customer keeps. Personal data without history: it goes with
-- the account, and taking a store out deletes the row.
CREATE TABLE "favourite_stores" (
    "user_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "favourite_stores_pkey" PRIMARY KEY ("user_id", "store_id")
);
CREATE INDEX "favourite_stores_store_id_idx" ON "favourite_stores"("store_id");

ALTER TABLE "favourite_stores"
    ADD CONSTRAINT "favourite_stores_user_id_fkey" FOREIGN KEY ("user_id")
        REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "favourite_stores_store_id_fkey" FOREIGN KEY ("store_id")
        REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
