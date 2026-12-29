# ADR-0053: Our own vector map, road routes, place search and live map

- **Status:** Accepted for building (owner request of 2026-12-26), T-MAPS-003 to T-MAPS-006. Extends [ADR-0032](0032-map-capability-ports.md) and [ADR-0045](0045-self-hosted-map-tiles.md). D-163 to D-166 are approved.
- **Date:** 2026-12-26

## Context

The map was one light Arabic picture set. Couriers saw two markers and no way between them, staff drew delivery zones by pasting GeoJSON, nobody could see all couriers at once, and addresses could not be searched. The owner asked for a map of our own design and for tools like those of large delivery platforms. No purchase is authorised.

## Decisions

**One data file, four styles.** `deploy/maps/style/generate.mjs` makes `light-ar`, `light-en`, `dark-ar` and `dark-en` from one palette. The build publishes the city as one vector file (PMTiles) with the styles and fonts, and the same map drawn as pictures, one set per style. A new colour or road width is a new style, not new data. There is no tile server: Caddy serves files.

**Four designs, chosen by the operator (added 2026-12-26).** `streets` (the default, D-166; close to Google Maps in look), `wassel`, `delivery` and `mono`. The policy keeps the choice and the server fills `{design}` in the addresses, so neither the apps nor the consoles need a release. The look of well-known maps is followed, their files and names are not used. Pictures are stored with a palette of 256 colours, which halves their size.

**Web consoles draw the vector map with MapLibre GL JS** (`packages/map-web`, shared by both consoles). It works under the existing Content Security Policy. If the vector map cannot load it falls back to the pictures, then to plain ground; pins and zones are always drawn. Zones are drawn with Terra Draw; the GeoJSON box stays for the keyboard, for holes and for outlines of more than 500 corners.

**The apps stay on `flutter_map` with our pictures.** MapLibre for Flutter is a native plugin: it changes the Android and iOS builds, and neither a build nor a phone was available to test it. The apps get the same design in the right language and theme, with our own pins, route lines and controls drawn in Flutter. What they lack is smooth rotation and labels that stay upright. Changing later touches `packages/mobile-core/lib/src/map` only; the server already gives the vector address.

**The apps draw the vector map too (added 2026-12-28, T-MAPS-008, owner request).** This replaces the paragraph above. The pictures covered Aden and Ad Dali only, and drawing the world as pictures is not possible, while the vector file already held it. `flutter_map_maplibre` puts the MapLibre engine under `flutter_map` as one layer, so pins, routes, gestures and the address picker stay as they are; continuous integration now builds both Android apps, which was the reason to wait. The pictures remain the fallback: when the style cannot be fetched, when the engine reports that it cannot draw, or when it has not started after 10 seconds. Alternatives: `vector_map_tiles` (pure Dart) has only beta versions for our `flutter_map`; drawing pictures on the server needs memory the server does not have. Cost: a native library of 16 MB (arm64) or 12 MB (32-bit ARM) before compression, and a young package (0.x), pinned to exact versions. While the map is moved, pins can run a frame or two ahead of it.

**OSRM for routes.** It is a small process with prepared data: fast and simple. Valhalla was compared on its documented features, not run: it adds scooter, bicycle and pedestrian profiles, avoidances and time-dependent speeds from one data set, but needs more memory and tuning, and has no better road data, since both read OpenStreetMap. Move to it if couriers need profiles other than the car, or if we get traffic data. The `routing` port hides the choice.

**Every road distance is `UNVERIFIED`.** Fees, pay and dispatch keep using the straight line until the check in [maps.md](../maps.md#9-check-the-routes-in-aden-before-using-them-for-money) has passed and the owner approves it. No travel time is shown to a courier on foot or on a bicycle, because the times are those of a car.

**Photon for place search and reverse lookup.** Search helps to move the pin; the saved coordinates stay the address. The answer of a reverse lookup is shown as "near …" and never replaces what the customer typed. Landmark and courier notes were already part of the address.

**Neither service is reachable from outside, and neither logs.** The API asks them on a private network, with a time limit. Public demo servers are refused by the configuration. When one fails, the apps show a straight line or no search.

**The live map shows no more than the work needs.** It needs `deliveries.manage` and `couriers.manage`. The list rounds each customer's point to about 100 m. Opening one delivery shows the exact point and writes an audit record. The customer's route starts at the rounded courier position. Coordinates are removed from logs.

**Stores see their coverage and cannot change it** (D-163): coverage decides fees and who can order, so Operations edits it.

## Consequences

- Existing single-style pictures keep working: the address without `{style}` is still accepted.
- A map build is larger and takes longer ([maps.md](../maps.md#1-build)).
- Two optional containers (routing 512 MB limit, search 1 GB limit), and their data has to be rebuilt to stay current.
- The route quality in Aden is unknown until someone who knows the city checks it.
