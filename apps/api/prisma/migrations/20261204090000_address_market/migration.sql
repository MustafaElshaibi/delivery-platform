-- T-GEO-012 (DC-003): a customer address is bound to its settlement market.
ALTER TABLE "addresses" ADD COLUMN "market_id" UUID;

ALTER TABLE "addresses" ADD CONSTRAINT "addresses_market_id_fkey"
  FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Bind existing rows only where exactly one active market serves the pin; never guess.
UPDATE "addresses" a
   SET "market_id" = s.market_id
  FROM (
    SELECT ad.id, (array_agg(DISTINCT m.id))[1] AS market_id
      FROM "addresses" ad
      JOIN service_areas sa ON sa.status = 'ACTIVE' AND extensions.ST_Covers(
             sa.boundary,
             extensions.ST_SetSRID(extensions.ST_MakePoint(ad.longitude, ad.latitude), 4326)::extensions.geography)
      JOIN cities c ON c.id = sa.city_id AND c.status = 'ACTIVE'
      JOIN markets m ON m.id = c.market_id AND m.status = 'ACTIVE'
     GROUP BY ad.id
    HAVING count(DISTINCT m.id) = 1
  ) s
 WHERE a.id = s.id;
