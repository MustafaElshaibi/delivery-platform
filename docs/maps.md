# Self-hosted map tiles

The map of the launch city is rendered **once** into static PNG files, copied to the server and served by the reverse proxy on the files domain. Nothing else runs: no tile server, key, account or third party at run time (D-020, [ADR-0045](adr/0045-self-hosted-map-tiles.md)). This covers the `tiles` capability only: geocoding, routing and travel time stay off. Map policy and ports: [maps-and-geography.md](maps-and-geography.md).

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

It extracts the city from a [Protomaps daily build](https://build.protomaps.com) (they stay online for about a week, so an old date cannot be rebuilt), fetches the fonts (checked against `fonts.sha256`), renders every tile with a renderer that has no network, and publishes `<out>/<version>/<z>/<x>/<y>.png` (512 px images) plus `build.json` (not served). Any failed, empty, blank or wrongly sized tile, or a label needing a glyph range that is not listed, stops the build and publishes nothing. An existing version is never overwritten. Proxy variables and `SSL_CERT_FILE` are passed to the downloads when set.

**Measured** (Aden, defaults, 4 cores, build of 2026-12-22): 8,226 tiles; 3,226 distinct files (the other 5,000, mostly sea, are hard links); 75 MiB of tiles, 82 MB on disk (121 MB if the links were copied as separate files); 130 to 160 seconds with the images already pulled.

## 2. Copy to the server

Skip this if you built on the server. Keep the hard links (`-H`; `tar` keeps them too):

```sh
rsync -aH deploy/map-tiles/<version> <user>@<server>:<repository>/deploy/map-tiles/
```

The proxy reads `deploy/map-tiles` (or `MAP_TILES_DIR` in `deploy/.env`) read-only. Before the first map exists, Docker creates the directory, owned by root: `sudo chown <user> deploy/map-tiles` before copying into it. A server that ran before this change needs the proxy recreated once: `docker compose -f compose.yaml [-f compose.data.yaml] up -d --force-recreate proxy`.

Check: `curl -sI https://<FILES_DOMAIN>/map-tiles/<version>/12/2560/1901.png` answers `200`, `image/png`, `immutable` (that tile is central Aden).

## 3. Switch on (admin, Maps page)

Platform value (the customer app asks without a market):

| Field | Value |
|---|---|
| Capability | Tiles, switched on |
| Provider | Self-hosted (OSM data) |
| Tile address | `https://<FILES_DOMAIN>/map-tiles/<version>/{z}/{x}/{y}.png` |
| Attribution | `© OpenStreetMap contributors, Protomaps` |
| Keep results for | `2592000` (30 days): our own files never change under an address, and phones then download less |
| Lowest and highest zoom | 8 and 16 |
| Covered area | west 44.75, south 12.70, east 45.25, north 13.05 |

The zooms and area must match the build (`build.json`).

## 4. Update, another city, switch off, roll back

- **Update the data:** build again (a new date gives a new version), copy, then change the version in the tile address. Keep the previous directory until you no longer want to go back.
- **Same day, changed box, zooms or style:** pass `--version <date>-2`. Never edit files under a published version: clients and caches keep them for a year.
- **Another city:** `--bbox`, `--version <city>-<date>`. One address serves one covered area: a second city needs its own market value (the customer app reads only the platform value today), or one box holding both. If the build reports missing glyph ranges, add their sums to `fonts.sha256`. The blank-tile check expects the map data to cover the whole box.
- **Switch off:** turn Tiles off on the Maps page. The files can stay or be deleted.
- **Roll back:** put the previous version back in the tile address.

## 5. How it is served, and privacy

`deploy/Caddyfile` serves only `GET`/`HEAD` of `/map-tiles/<version>/<z>/<x>/<y>.png` with `Cache-Control: public, max-age=31536000, immutable`; a missing tile is a `404` (never a storage request), other methods `405`, and there is no listing. **A tile address shows where someone is looking, so it is not written to the access log**, over HTTPS or in the HTTP redirect. An unexpected server error (5xx) would still be reported by Caddy's error log with its address. `map-tiles` is therefore reserved: do not name a storage bucket so.

`deploy/maps/check-serving.sh` proves this with the real Caddy image, Caddyfile and `compose.yaml` (it starts only the proxy and a storage stand-in).

## 6. Style

`deploy/maps/style/ar.json` is generated: the light flavour of `@protomaps/basemaps` **5.7.2** with `lang: 'ar'`, without icons (no sprite sheet) and without the `landcover` layer (only visible below zoom 7). Regenerate with `deploy/maps/style.sh` (change the version or `style/generate.mjs` first). Labels are in one language for everybody: Arabic where the data has it, otherwise the local name.

## 7. Licences and attribution

As the sources state them; not legal advice.

| Part | Source says | Where |
|---|---|---|
| Tiles (map data) | Produced Works of OpenStreetMap under the ODbL; web and native apps must visibly attribute © OpenStreetMap. Also OSM water polygons (ODbL) and Natural Earth (public domain) | protomaps/basemaps `README.md`, `LICENSE_DATA.md` |
| Style | Code BSD-3-Clause (notice kept in `style/LICENSE.md`), visual design CC0. Crediting Protomaps is requested, not required | `LICENSE.md`, `README.md` |
| Landcover data | CC BY 4.0 (ESA WorldCover). The layer is left out of the style | `LICENSE_DATA.md` |
| Fonts (Noto Sans) | SIL Open Font License 1.1. Used to draw the images; the font files are not deployed | basemaps-assets `fonts/OFL.txt` |

**For the owner or a lawyer to confirm:** that the attribution text and its place in the app satisfy the [OSM attribution rules](https://www.openstreetmap.org/copyright) (the app shows plain text, not a link); whether the ODbL asks anything more of a business serving these images; the terms for using the free daily builds (their documentation site was not reachable when this was written, and we rely on no service promise from them); and that the names and boundary lines shown for Yemen are acceptable to publish.
