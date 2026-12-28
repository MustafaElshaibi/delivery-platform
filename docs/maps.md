# Our own map, routes and place search

The map of the launch city is built **once** into files, copied to the server and served by the reverse proxy on the files domain: no tile server, key, account or third party at run time ([ADR-0045](adr/0045-self-hosted-map-tiles.md), [ADR-0053](adr/0053-own-vector-map-routing-and-live-map.md)). Routes and place search are two optional containers (section 8). Map policy and ports: [maps-and-geography.md](maps-and-geography.md).

> Built and served on a development machine only. Nothing here has run on a purchased server.

## 1. Build

Any Linux machine with bash, Docker and internet access (`build.protomaps.com`, `protomaps.github.io`, the image registry):

```sh
deploy/maps/build.sh            # Aden, zooms 8-16, newest daily build, into deploy/map-tiles/
```

| Option (or variable) | Default |
|---|---|
| `--bbox W,S,E,N` (`BBOX`) | `44.75,12.70,45.25,13.05` (Aden) |
| `--minzoom`, `--maxzoom` (`MINZOOM`, `MAXZOOM`) | 8, 16 |
| `--date YYYYMMDD` (`BUILD_DATE`) | newest daily build |
| `--version NAME` (`VERSION`) | the build date |
| `--out DIR` (`OUT_DIR`) | `deploy/map-tiles` |
| `--designs LIST` (`DESIGNS`) | `streets,wassel,delivery,mono`: the designs to draw (section 6) |

It extracts the city from a [Protomaps daily build](https://build.protomaps.com) (they stay online for about a week, so an old date cannot be rebuilt), fetches the fonts (checked against `fonts.sha256`), draws every tile with a renderer that has no network, and publishes:

- `<out>/<version>/`: `city.pmtiles`, one `<design>-<style>.json` per design and style and `fonts/`, for the web consoles;
- `<out>/<version>-<design>-<style>/<z>/<x>/<y>.png` (512 px images) plus `build.json` (not served), for the apps.

 Any failed, empty, blank or wrongly sized tile, or a label needing a glyph range that is not listed, stops the build and publishes nothing. An existing version is never overwritten. Proxy variables and `SSL_CERT_FILE` are passed to the downloads when set.

**Measured** (Aden, 4 cores, build of 2026-12-26, design `streets` for the whole box): 8 MB for the vector map, and 8,226 tiles per style, of which about 5,000 are hard links (mostly sea): 47 to 50 MB per style, 195 MB per design, 464 seconds on a busy machine. All four designs together are therefore about 800 MB and half an hour (calculated, not measured). Draw only the design in use with `--designs` if disk is short; the operator can then switch only between the designs that were drawn.

## 2. Copy to the server

Skip this if you built on the server. Keep the hard links (`-H`; `tar` keeps them too):

```sh
rsync -aH deploy/map-tiles/<version> deploy/map-tiles/<version>-* <user>@<server>:<repository>/deploy/map-tiles/
```

The proxy reads `deploy/map-tiles` (or `MAP_TILES_DIR` in `deploy/.env`) read-only. Before the first map exists, Docker creates the directory, owned by root: `sudo chown <user> deploy/map-tiles` before copying into it. A server that ran before this change needs the proxy recreated once: `docker compose -f compose.yaml [-f compose.data.yaml] up -d --force-recreate proxy`.

Check: `curl -sI https://<FILES_DOMAIN>/map-tiles/<version>-streets-light-ar/12/2560/1901.png` answers `200`, `image/png`, `immutable` (that tile is central Aden), and `…/map-tiles/<version>/streets-light-ar.json` answers `200`.

## 3. Switch on (admin, Maps page)

Platform value, for every city without its own (section 4a):

| Field | Value |
|---|---|
| Capability | Tiles, switched on |
| Provider | Self-hosted (OSM data) |
| Tile address | `https://<FILES_DOMAIN>/map-tiles/<version>-{design}-{style}/{z}/{x}/{y}.png` |
| Vector style address | `https://<FILES_DOMAIN>/map-tiles/<version>/{design}-{style}.json` |
| Map design | one of the pictures; it can be changed later on its own |
| Attribution | `© OpenStreetMap contributors, Protomaps` |
| Keep results for | `2592000` (30 days): our own files never change under an address, and phones then download less |
| Lowest and highest zoom | 8 and 16 |
| Covered area | west 44.75, south 12.70, east 45.25, north 13.05 |

`{design}` and `{style}` are written as they stand. The server puts the chosen design in, so changing it needs no app release; phones show it when they next ask for the map. Each client puts in its own language and theme (`light-ar`, `light-en`, `dark-ar`, `dark-en`). App versions that do not know it get `light-ar`. An address without `{style}` (an older build) still works, with one look for everybody; without a vector style address the consoles use the pictures.

The zooms and area must match the build (`build.json`).

## 4. Update, another city, switch off, roll back

- **Update the data:** build again (a new date gives a new version), copy, then change the version in both addresses. Keep the previous directory until you no longer want to go back.
- **Only the design changed:** edit `style/designs.mjs`, run `style.sh`, build under a new version. The consoles need only the new style file; the apps need the pictures drawn again.
- **Same day, changed box, zooms or style:** pass `--version <date>-2`. Never edit files under a published version: clients and caches keep them for a year.
- **Another city:** see section 4a.
- **If the build reports missing glyph ranges,** add their sums to `fonts.sha256`. The blank-tile check expects the map data to cover the whole box.
- **Switch off:** turn Tiles off on the Maps page. The files can stay or be deleted.
- **Roll back:** put the previous version back in both addresses.

## 4a. A map for another city

**Only the pictures need this.** Current versions of the apps and both consoles draw the vector map wherever its file has data, whatever the covered area says (section 4b). The pictures are what older app versions show, and what the others fall back to.

One set of files covers one city; each city can have its own (T-MAPS-007).

1. Geography page: add the city and its delivery areas. The areas tell the server which city a place belongs to.
2. Build with the city's box: `deploy/maps/build.sh --bbox W,S,E,N --version <city>-<date>`, then copy it as in section 2. Every city needs its own space: about 200 MB for one design of a box like Aden's.
3. Maps page, **Settings for**: choose the city and enter the addresses and the covered area of its build. The form starts with the settings the city uses now, and saving copies **all** of them to the city, so check search and routes too.

The city's settings go before its market's, and those before the platform's. A place outside every delivery area gets the map of the nearest active city within 50 km, else the platform's. A city that is not active yet can already be seen on its Geography page.

**In a new country** (T-GEO-013), do this first on the Geography page: add the country, a region, a market with its currency, and the city with its areas. Then a super admin activates the country, Operations the region, and Finance sets the market's cash limit, delivery fee and commission before a super admin activates the market. Last come the city and its areas.

**Search and routes have one server each**, set by `MAPS_PHOTON_URL` and `MAPS_OSRM_URL`, whatever the city. The default road data is all of Yemen. For a second country, load data that holds both countries.

**Known limit of the pictures:** a customer without an address who does not share their location starts on the platform's map, and cannot move from there to another city. The vector map has no such limit.

## 4b. What the apps show

With a **vector style address**, the apps draw the vector map (T-MAPS-008): the whole world if the file holds it, with streets where it holds zoom 15. Staging's `wide-20261227` is such a file (1.5 GB, zooms 0 to 15). The covered area and the zooms on the Maps page then describe the pictures only; the middle of the area is still where the address picker opens when nothing better is known. Whether we deliver to a place is decided by the delivery areas, never by the map.

If the vector map cannot be loaded or drawn on a phone, the app shows the pictures. Outside their area it then says that the map could not be loaded.

The engine keeps what it has loaded in the app's own storage for as long as the file server allows (a year for our files, 50 MB at most by its default); **Keep results for** counts for the pictures only. It writes its own errors to the phone's log; what they say about the place shown was not checked, and nothing of it is sent to us.

## 5. How it is served, and privacy

`deploy/Caddyfile` serves only `GET`/`HEAD` of the tiles, `city.pmtiles`, the style files and the fonts below `/map-tiles/`, with `Cache-Control: public, max-age=31536000, immutable`; a missing tile is a `404` (never a storage request), other methods `405`, and there is no listing. **A tile address shows where someone is looking, so it is not written to the access log**, over HTTPS or in the HTTP redirect. An unexpected server error (5xx) would still be reported by Caddy's error log with its address. `map-tiles` is therefore reserved: do not name a storage bucket so.

`deploy/maps/check-serving.sh` proves this with the real Caddy image, Caddyfile and `compose.yaml` (it starts only the proxy and a storage stand-in).

## 6. Design

Four designs, each in light and dark, Arabic and English. The operator picks one on the Maps page, for the platform or for a market.

| Design | Look |
|---|---|
| `streets` (default) | What people know from the big street maps: blue-grey roads, bright water, many places named in colour |
| `wassel` | Warm cream ground and yellow roads, from the [design system](design-system.md) |
| `delivery` | Light and quiet, soft peach main roads, only shops, food and care named: for ordering |
| `mono` | Greys with strong names: pins and routes stand out most |

`streets` resembles Google Maps in its habits only. Its colours are chosen by us, the data is OpenStreetMap, and it uses no picture, icon, font or name of Google. The same holds for `delivery` and the maps of delivery apps; it was made from the idea, not from a comparison with a particular app.

`deploy/maps/style/designs.mjs` holds the colours, road weights and named places of each design; `generate.mjs` turns them into style files, starting from the layers of `@protomaps/basemaps` **5.7.2**. The style files are never edited by hand: run `deploy/maps/style.sh`, which also refuses names with too little contrast (4.5:1 on the ground, 3:1 on water). Labels are in the style's language where the data has it, otherwise the local name.

**A new design** needs an entry in `designs.mjs`, its name in `MAP_DESIGNS` (API) and `DESIGNS` (admin console) with the two texts, and four small pictures in `apps/admin-web/src/assets/map-designs`. Then build a new version of the map.

Pins, vehicles, route lines and zones are ours and not part of the map files. Their shapes are in `packages/design-system/assets/map-icons.json`, from which both the consoles (`packages/map-web`) and the apps (`packages/mobile-core/lib/src/map`) draw. State is never shown by colour alone: pins differ in shape and picture, and lists say the state in words.

## 7. Licences and attribution

As the sources state them; not legal advice.

| Part | Source says | Where |
|---|---|---|
| Tiles (map data) | Produced Works of OpenStreetMap under the ODbL; web and native apps must visibly attribute © OpenStreetMap. Also OSM water polygons (ODbL) and Natural Earth (public domain) | protomaps/basemaps `README.md`, `LICENSE_DATA.md` |
| Style | Code BSD-3-Clause (notice kept in `style/LICENSE.md`), visual design CC0. Crediting Protomaps is requested, not required | `LICENSE.md`, `README.md` |
| Landcover data | CC BY 4.0 (ESA WorldCover). The layer is left out of the style | `LICENSE_DATA.md` |
| Fonts (Noto Sans) | SIL Open Font License 1.1. Used to draw the pictures, and served as glyph files to the consoles | basemaps-assets `fonts/OFL.txt` |

**For the owner or a lawyer to confirm:** that the attribution text and its place in the app satisfy the [OSM attribution rules](https://www.openstreetmap.org/copyright) (the app shows plain text, not a link); whether the ODbL asks anything more of a business serving these images; the terms for using the free daily builds (their documentation site was not reachable when this was written, and we rely on no service promise from them); and that the names and boundary lines shown for Yemen are acceptable to publish.

## 8. Routes and place search (optional)

Two containers in `deploy/compose.maps.yaml`, on a network without internet access. They publish no port and keep no log; only the API asks them. Without them everything works as before: straight lines, no search box.

**Routes (OSRM).** Prepare the roads, then start:

```sh
deploy/maps/routing.sh                              # Yemen from Geofabrik into deploy/map-routing/<date>/
# in deploy/.env:          MAP_ROUTING_VERSION=<date>
# in deploy/env/api.env:   MAPS_OSRM_URL=http://routing:5000
cd deploy && docker compose -f compose.yaml [-f compose.data.yaml] -f compose.maps.yaml up -d
```

Then on the Maps page switch on **Routing** and **Travel time** with the provider OSRM and the attribution `© OpenStreetMap contributors`. To update, prepare a new version, change `MAP_ROUTING_VERSION` and run `up -d` again; to go back, put the old version back.

**Place search (Photon).** It has no official image and its data must be prepared by hand. Put `photon.jar` ([releases](https://github.com/komoot/photon/releases)) and a `photon_data` directory imported with the languages `ar` and `en` into `deploy/map-search/`, set `MAPS_PHOTON_URL=http://place-search:2322`, pin a Java image by digest in `PHOTON_JAVA_IMAGE`, add `--profile place-search` to the command above, and switch on **Geocoding** and **Reverse geocoding**. **Not tried:** neither the jar nor the data could be downloaded while this was built, so only our side was tested, against a stand-in with Photon's documented answers. Try it on the staging server first.

**What was tried.** `routing.sh` and the OSRM container (same image, user, read-only disk and limits as in the compose file) with Aden's roads taken from our own map file, because the Geofabrik server dropped the connection. That data lacks turn restrictions and some one-way rules: it proves the software, not the routes. The download itself has not been tried.

## 9. Check the routes in Aden before using them for money

Road distances are marked `UNVERIFIED` and no fee, pay or dispatch rule reads them (D-020, T-PRICING-005). Before that changes:

1. Prepare the real data with `routing.sh`.
2. With someone who drives in Aden, choose at least 30 pairs of store and address over all districts, including the causeway to Little Aden, the way round the Crater, and streets that are closed or one-way in practice.
3. For each pair, note the distance driven and the time, by day and in the evening, and compare them with the route on the live map.
4. Look at every pair that differs by more than 15 % and correct the map in OpenStreetMap where it is wrong; then prepare the data again.
5. Give the owner the table. The limit at which routes are good enough for fees is the owner's decision (D-164).
