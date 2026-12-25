-- CreateTable
CREATE TABLE "favourite_stores" (
    "customer_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "favourite_stores_pkey" PRIMARY KEY ("customer_id","store_id")
);

-- CreateIndex
CREATE INDEX "favourite_stores_store_id_idx" ON "favourite_stores"("store_id");

-- AddForeignKey
ALTER TABLE "favourite_stores" ADD CONSTRAINT "favourite_stores_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "favourite_stores" ADD CONSTRAINT "favourite_stores_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

