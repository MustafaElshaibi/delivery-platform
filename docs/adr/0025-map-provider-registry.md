# ADR-0025: Map providers as a policy, with the provider list in code

**Status:** Accepted (engineering choice, reversible) · 2026-12-05 · T-GEO-010, D-020

## Context

D-020 asks for provider-independent tiles, geocoding, reverse geocoding, routing and travel time, possibly from different providers, chosen in the dashboard. No provider is bought and no adapter exists yet.

## Decision

- One policy, `maps.providers` (ADR-0012), scoped PLATFORM, MARKET and (since T-MAPS-007) CITY: a choice, a switch, an attribution and a caching time per capability. No new tables; revisions, audit, history and concurrency come from the policy store. A market override replaces the whole value.
- The provider list and what each can be chosen for is code (`domain/map-providers.ts`).
- Changing it needs `maps.manage` (SUPER_ADMIN only, because switching a provider on can later cost money).
- Switching on needs a provider and an attribution; tiles also need an `https` template with `{z}`, `{x}`, `{y}`. The public OpenStreetMap servers are refused.
- Caching is off unless a time is entered. No provider's terms are assumed: whoever switches one on checks them.
- **No keys in the policy** (revisions and the audit log keep values): templates with key, token or password parameters are refused.
- Public `GET /maps/tiles` returns only the tile source, and nothing when it is off.

## Consequences

- Nothing calls a provider yet. A providers' API key needs a design with the first real provider (environment or secret store, and for tiles a client-restricted key); until then only a key-less tile source works.
- Adapters, map screens and road-distance pricing remain separate work. Straight-line distance stays labelled as such.
- A new provider is a code change; choosing one is configuration.

## Amendment (T-MOBILE-009): what the tile source covers

The tiles choice may also state `minZoom`, `maxZoom` (0 to 22, min <= max: the zooms the source has) and `bounds` (`west`, `south`, `east`, `north`). All are optional and null by default, so values and revisions stored earlier still parse with the same meaning; nothing is guessed when null. `GET /maps/tiles` returns them. Apps use them to scale the highest tiles beyond `maxZoom` and to keep a map picker inside the covered area. `bounds` describes the tiles, not where delivery is served: coverage stays the API's check.

## Amendment (T-MAPS-007): a map for each city

- **Scope CITY added.** One set of map files covers one area, and a market can hold several cities, so a value per market was not enough. The order is city, market, platform, as for every policy. A city's own value replaces the whole value, search and routes included.
- **The server chooses, not the app.** A client says what it shows: a city, or a place. For a place, the city whose active areas cover it counts, else the nearest one within 50 km, so that a point just outside the zones still gets a map. This choice is never used for coverage or prices.
- **Little location data.** The apps round the place to two decimals (about 1 km), and send only a chosen point, a saved address, a store or a delivery. The customer app does not send the phone's location for this until the customer taps "Use my location".
- Without a city or place the answer is the platform's map, as before.
