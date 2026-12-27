# Session 67: a map for each city (2026-12-27)

The owner asked whether any city in Yemen or the other supported countries can be added. Cities could; maps could not, because the apps and the merchant portal knew only the platform's map. The owner approved building it.

## Built (T-MAPS-007, [ADR-0025](../adr/0025-map-provider-registry.md) amendment)

- `maps.providers` can be set per city. City, then market, then platform.
- `GET /maps/tiles` takes `cityId` or a place. Place search, reverse search and routes use the settings of the city concerned.
- Both apps, the merchant portal and the admin console ask for the map of the city they show. The address map changes to the customer's city after "Use my location".
- Maps page: a city can be chosen. Live map: a city choice when the market has several.
- How to add a city's map: [maps.md](../maps.md), section 4a. No migration. Release the API before the consoles and apps.

## Checks

- Lint, format, types, rules, docs coverage, OpenAPI lint and export: clean.
- API: 935 unit (3 skipped), 18 e2e, 1,925 integration (2 skipped; all 126 files, one process each over two test databases). New: the order of the settings, and places inside, near and far from a city.
- Web unit: admin 168, merchant 85. Mobile: core 103, customer 432, courier 212; all analyse clean.
- Browser journeys: admin 48, merchant 18, all pass.

## Known limits

- A customer without an address who does not share their location starts on the platform's map and cannot move from there to another city.
- One search server and one routing server for all cities. The default road data is Yemen.
- Not tried: a second real city's map files on a server, a phone.
