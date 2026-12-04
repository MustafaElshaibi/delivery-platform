-- T-GEO-009: languages offered per market. Existing markets offer both, Arabic by default.
ALTER TABLE "markets"
  ADD COLUMN "languages" TEXT[] NOT NULL DEFAULT ARRAY['ar', 'en']::TEXT[],
  ADD COLUMN "default_language" CHAR(2) NOT NULL DEFAULT 'ar';

-- Prisma lists are nullable by default, so NOT NULL above is deliberate.
ALTER TABLE "markets"
  ADD CONSTRAINT "markets_languages_check" CHECK (
    cardinality("languages") BETWEEN 1 AND 2
    AND "languages" <@ ARRAY['ar', 'en']::TEXT[]
    AND (cardinality("languages") = 1 OR "languages"[1] <> "languages"[2])
  ),
  ADD CONSTRAINT "markets_default_language_check" CHECK ("default_language" = ANY ("languages"));
