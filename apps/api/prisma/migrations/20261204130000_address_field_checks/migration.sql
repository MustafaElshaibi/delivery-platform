-- T-GEO-009: the same limits the API applies to the typed address fields.
ALTER TABLE "addresses"
  ADD CONSTRAINT "addresses_country_code_check" CHECK ("country_code" ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT "addresses_region_length_check" CHECK (char_length("region") BETWEEN 1 AND 80),
  ADD CONSTRAINT "addresses_city_length_check" CHECK (char_length("city") BETWEEN 1 AND 80),
  ADD CONSTRAINT "addresses_district_length_check" CHECK (char_length("district") BETWEEN 1 AND 80),
  ADD CONSTRAINT "addresses_street_length_check" CHECK (char_length("street") BETWEEN 1 AND 80),
  ADD CONSTRAINT "addresses_building_length_check" CHECK (char_length("building") BETWEEN 1 AND 80),
  ADD CONSTRAINT "addresses_floor_length_check" CHECK (char_length("floor") BETWEEN 1 AND 80),
  ADD CONSTRAINT "addresses_unit_length_check" CHECK (char_length("unit") BETWEEN 1 AND 80),
  ADD CONSTRAINT "addresses_landmark_length_check" CHECK (char_length("landmark") BETWEEN 1 AND 80),
  ADD CONSTRAINT "addresses_postal_code_length_check" CHECK (char_length("postal_code") BETWEEN 1 AND 20);
