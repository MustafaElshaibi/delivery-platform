# Session 64 (2026-12-26): our own map, road routes, live map

Tasks T-MAPS-003 to T-MAPS-006, asked for by the owner. Branch `claude/trusting-cori-knyuni` from `main` at `fed23ba`. Not merged. Decisions: [ADR-0052](../adr/0052-own-vector-map-routing-and-live-map.md). No migration.

## Built

- **Map files** (`deploy/maps`): four generated styles (light and dark, Arabic and English); one build gives a vector map and pictures per style; Caddy serves both.
- **Shared console map** (`packages/map-web`): MapLibre, pins, routes, zones, zone drawing; falls back to pictures, then to plain ground.
- **Admin console:** live map with one-delivery panel and assignment, zones drawn on the map, store coverage.
- **Merchant portal:** read-only coverage map.
- **Apps:** shared pins, route lines and buttons in `packages/mobile-core`; courier route screen; road line, estimated time and address search for customers.
- **API:** OSRM and Photon adapters behind the existing ports; routes in [api-contracts.md](../api-contracts.md).
- **Server:** `compose.maps.yaml`, `maps/routing.sh`, two optional settings.

## Checks

- Lint, format, types, protected files, OpenAPI (fresh and linted), docs coverage: pass.
- API unit 931 passed, 3 skipped; e2e 18; integration in two halves on two databases, 1,913 passed, 2 skipped and one failed, in `transactional-email` (it reads the attempt just after the mail arrives); that file passed 8 of 8 when run again alone, and nothing here touches it.
- Web unit: admin 166, merchant 82, map 9, design system 7.
- Playwright on the built consoles: merchant 8 of 8; admin 46 of 47, and the failed one was a new live-map journey that clicked while the map was moving. The test now turns motion off, and both live-map journeys pass.
- Flutter: core 103, customer 431, courier 212; analyze clean.
- Production images of both consoles build.
- Full Aden map build and `check-serving.sh`.
- OSRM container with the limits of the compose file, asked by our adapter and from the live map in a browser. Roads came from our own map file.

## Not done or not verified

- **Geofabrik download:** the server dropped every connection from this environment, although the host is allowed. `routing.sh` was run with a local file.
- **Photon:** neither jar nor data could be downloaded. Only a stand-in was used.
- **Route quality in Aden** (steps in [maps.md](../maps.md#9-check-the-routes-in-aden-before-using-them-for-money)).
- A real phone with GPS, Android and iOS builds, the mobile journeys, and a server deployment.

## Next

Deploy to staging, build the map and the roads there, switch on tiles, then routing for staff and couriers. D-163 to D-165 wait for the owner.
