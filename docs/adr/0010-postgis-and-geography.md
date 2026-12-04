# ADR-0010: PostGIS placement and spatial data access

- **Status:** Accepted
- **Date:** 2026-11-25 (session 8)
- **Implements:** T-GEO-001 (plan §3, §8.2, §9.3 "geographic data")

## Context

The plan asks for cities and service areas as manageable data (never hard-coded), with spatial types such as `geography(Point, 4326)`, a single longitude/latitude convention in API contracts, and validated geographic bounds. Prisma 7 manages only the `public` schema and has no spatial types.

## Decision

1. **PostGIS lives in a dedicated `extensions` schema** (`CREATE EXTENSION postgis SCHEMA extensions`, migration `geo_core`). Prisma never sees `spatial_ref_sys` or PostGIS functions as drift. The runtime role gets `USAGE` on the schema and only SELECT on `spatial_ref_sys`; the `public`-only default privileges (ADR-0007) do not reach it.
2. **Everything spatial is schema-qualified** in SQL (`extensions.ST_Covers`, `extensions.geography`). Nothing depends on `search_path`.
3. **Boundaries are `geography(MultiPolygon, 4326)`.** Geodesic: areas and coverage are correct in metres without projection. Polygon input is stored with `ST_Multi`.
4. **Prisma models the table; raw SQL handles the column.** `boundary` is `Unsupported(...)`, so Prisma cannot create or read it. Writes and boundary reads use parameterised `$queryRaw` tagged templates (GeoJSON passed as a parameter to `ST_GeomFromGeoJSON`), never `$queryRawUnsafe`. The id defaults to `uuidv7()` in the database for raw inserts.
5. **The GiST index is declared in `schema.prisma`** (`@@index([boundary], type: Gist, map: ...)`). Without it Prisma plans to drop the index in the next migration (found with the drift probe).
6. **Coordinate conventions:** points in the API are `{ lat, lng }` objects; boundaries are standard GeoJSON with `[lng, lat]` positions (RFC 7946). Tests prove that a swapped point is not covered.
7. **Validity:** structure (closed rings, ≥ 4 positions, 2D, ranges, ≤ 50 polygons, ≤ 10 000 positions) is checked in the domain; geometric validity (self-intersection) by `ST_IsValidReason` before writing, returning `400 INVALID_BOUNDARY` with the reason. A table CHECK (`ST_IsValid`, not empty) is the backstop.
8. **Request size:** `/api/v1/admin/geo/*` accepts JSON bodies up to 512 kB, enough for 10 000 positions at full precision (about 400 kB compact). Every other route keeps the global 100 kB limit. A first body parser matches only geo routes (body-parser `type` function); the global parser then skips already-parsed bodies. Found because the 10 000-position cap was unreachable under 100 kB.
9. **Overlapping areas are allowed.** `ServiceAreaQueries.findAreaFor` returns the smallest active area in an active city that covers the point.

## Consequences

- **Precondition:** the target database must not already have PostGIS installed in another schema. `CREATE EXTENSION IF NOT EXISTS … SCHEMA extensions` would silently do nothing and the migration fails. The `postgis/postgis` image pre-installs it into `public` of `POSTGRES_DB`, so CI creates `delivery_test` itself (compose replaces the image init scripts). Some managed providers pre-enable PostGIS in `public`; check in T-OPS-003.
- Managed PostgreSQL must allow `CREATE EXTENSION postgis` for the migration role (most providers do; check in T-OPS-003).
- `prisma migrate dev` may wait on an interactive prompt when it detects drift. Run drift probes with stdin closed (`< /dev/null`) and a timeout, or use `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`.
- Addresses keep plain `latitude`/`longitude`; coverage checks build the point at query time. A generated geography column on `addresses` is only worth adding if a query needs "all addresses in an area".

## Amendment (session 16, DC-003)

`ServiceAreaQueries.citiesCovering` (every active city whose area covers a point) is replaced by `marketsAt`: the ACTIVE markets whose active cities' active areas cover the point, each with its cities. Browse shows one market only and asks (409 `MARKET_AMBIGUOUS`) where markets overlap; checkout keeps using the chosen branch's own city coverage (`coversInCity`). Service areas report `crossMarketOverlaps` (index-assisted `ST_Intersects`, shared edges excluded with `ST_Touches`, at most 10 per area).

## Amendment (session 30, DC-003, T-GEO-012)

The customer's address, not the branch, decides the market. `addresses.market_id` is bound when an address is saved or its pin moves: one serving market is bound, none leaves it empty, several need an explicit `marketId` (409 `MARKET_AMBIGUOUS`; 422 `MARKET_NOT_SERVING_LOCATION` for a choice that does not serve the pin). Quote and order refuse a branch of another market (422 `ADDRESS_MARKET_MISMATCH`) and a binding that no longer serves the pin (422 `ADDRESS_MARKET_UNAVAILABLE`). An unbound address (uncovered when saved, or older than the binding) is resolved at quote time without writing, and never guessed between markets. The market check runs before the quote is compared, so rebinding to another market after a quote gives `ADDRESS_MARKET_MISMATCH`. The bound value (including none) is part of the quote's cart hash, so binding an unbound address to the branch's own market after a quote gives `QUOTE_CHANGED`. The migration bound existing rows only where exactly one active market served them. This replaces the session-16 rule that choosing a branch fixed the market. Coverage inside the market stays with the branch (T-GEO-008).
