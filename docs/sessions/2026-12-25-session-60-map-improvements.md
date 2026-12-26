# Session 60 (2026-12-25): map improvements (T-MOBILE-012)

No API, migration, order or pricing change.

## What changed

- **Customer app, choosing an address:** the map asks the server whether the pin is served once it rests, says when it is not and does not take it. The form says the same for the device location. The store application, which uses the same map, has no such check.
- **Customer app, checkout:** the address on a small map, and "Change", which asks for a new quote.
- **Far-away hint:** in both places, when the address is more than 2 km from the device (D-122, open). Only with a location permission already given; the position stays on the phone.
- **Courier app:** the store and the customer on a small map in the active delivery. No route and no distance (D-020).
- **Shared code:** the map moved from the customer app to `packages/mobile-core` (`map.dart`). `flutter_map` and `latlong2` keep their versions and are now dependencies of the courier app too.

Without a tile source both apps show no map, as before: see [maps.md](../maps.md) to switch it on.

## Checks

Run locally on 2026-12-25; no CI run.

- Lint, formatting, type check and `rules:check`: pass.
- Mobile: client generated, format check and analyze clean; tests: mobile-core 78, customer 359, courier 172 passed.

## Not verified

- Not seen on a phone or with real map tiles: widget tests and rendered screenshots with stand-in tiles only.
- The mobile journeys (`pnpm mobile:integration`) were not run.
- API and web suites were not run: neither changed.
