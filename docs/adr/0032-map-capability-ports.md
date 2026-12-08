# ADR-0032: Map capability ports and distance provenance

- Status: accepted (engineering choice, 2026-12-09, T-MAPS-001)
- Decision source: D-020; extends ADR-0025

## Context

`maps.providers` already chooses a provider independently for tiles, geocoding, reverse geocoding, routing and travel time. No provider account or operational adapter exists. PostGIS and haversine calculations supply approximate straight-line distances for coverage, dispatch and courier pay. Distance-based delivery fees still wait for verified routing.

## Decision

- Six separate ports (`MapPresentation`, `TileSource`, `Geocoder`, `ReverseGeocoder`, `Router`, `TravelTimeEstimator`) return `ok`, `not_configured`, `unavailable` or `unsupported`. Successful results include the selected provider, policy attribution and policy cache TTL. Null TTL prohibits caching. Presentation metadata is derived from the selected tile source because renderer selection is a client concern, not a provider choice in `maps.providers`.
- `MapProviderResolver` reads the effective `maps.providers` policy for each operation. A disabled or absent choice returns `not_configured`; a selected real provider with no installed adapter returns `unavailable`. A capability mismatch returns `unsupported`. The keyless tile template remains usable as metadata without a network call. The public tile endpoint uses the same resolution boundary.
- A deterministic `test` choice is explicitly non-production. It requires `MAPS_TEST_ADAPTER_ENABLED=true` locally, which environment validation rejects in production. The resolver also refuses it in production. It makes no network call and its synthetic route is `UNVERIFIED`.
- Straight-line calculations return `{kind: 'STRAIGHT_LINE', approximate: true, meters}`. Router distances are `{kind: 'ROAD', meters, provider, verification}`. Pricing that needs road distance must accept `VerifiedRoadDistance`; the guard checks the market and finite nonnegative meters. A provider and market quality review must set verification before such a distance can be priced.
- The existing policy remains the admin selection and licensing record. Attribution is mandatory for an enabled choice. No provider SDK, key, public OSM tile server or Nominatim service is added.

## Limits

- The policy's provider list is a catalogue, not proof of contractual rights. Administrators must verify licence, attribution, cache rules and routing quality before enabling a real provider.
- No real geocoding, reverse geocoding, routing or travel-time adapter is installed. Road-distance delivery fees remain blocked by T-PRICING-005.
- Existing PostGIS query columns and legacy HTTP numeric fields are straight-line values at the database/API boundary; callers must wrap them as `StraightLineDistance` before using them in new domain calculations. The existing courier UI labels them as estimates.
