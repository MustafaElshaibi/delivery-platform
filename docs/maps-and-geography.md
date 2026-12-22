# Maps and geography

**Status:** PostGIS geography and admin map policy implemented; provider operations pending D-020. See [ADR-0025](adr/0025-map-provider-registry.md) and [ADR-0032](adr/0032-map-capability-ports.md).

Service-area polygons, point-in-area checks, coverage limits and dispatch proximity use PostGIS or great-circle distances. These distances are approximate straight lines, not road distances. Courier offers identify the numbers as straight-line estimates. Courier pay can use the approved straight-line calculation; delivery **fee** strategies based on road distance remain blocked until a routing provider is tested and verified in each market (T-PRICING-005).

`maps.providers` selects tiles, geocoding, reverse geocoding, routing and travel time separately at platform or market scope. Each enabled capability requires attribution; cache TTL is null unless its licence permits storage. `MapProviderResolver` exposes separate presentation, tile, geocoding, reverse geocoding, routing and travel-time ports and includes the chosen attribution with every successful result. Presentation metadata follows the chosen raster tile source; it is not another provider choice. With no choice the resolver returns `not_configured`; an installed account/adapter is required for real provider operations. A keyless HTTPS tile template remains available through `GET /maps/tiles`. Public OSM tile servers and policy-embedded credentials are refused.

The `test` adapter is synthetic, opt-in and refused in production. It never constitutes verified routing. A future real adapter must validate provider replies, respect the policy's licence and cache TTL, and document quality verification before returning a `VerifiedRoadDistance`. No provider is selected or purchased yet.

**Customer tracking map (T-MOBILE-004).** The customer app is the first screen that draws tiles (`flutter_map`). It asks `GET /maps/tiles` without a market, so only the platform value applies there, shows the attribution, and stores no tiles whatever `cacheTtlSeconds` allows. Distances shown are straight lines.
