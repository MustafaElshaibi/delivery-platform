# ADR-0045: Self-hosted, pre-rendered map tiles

- **Status:** Accepted (D-020, manager decision for the `tiles` capability), T-MAPS-002
- **Date:** 2026-12-22

## Context

The customer app draws a map but no tile source is chosen ([ADR-0025](0025-map-provider-registry.md)). D-020 asks for OSM data and allows a self-hosted provider; no purchase is authorised. The launch market is one city (Aden).

## Options

1. **Hosted tile provider** (MapTiler, Mapbox): quick, but needs an account, a key the policy may not hold (ADR-0025), recurring cost and a third party that sees every viewed area.
2. **Public OpenStreetMap servers:** not a production service; refused by the policy.
3. **Self-hosted tile server** (vector or raster): fresh rendering on demand, but another process to run, patch and size on a small VPS.
4. **Pre-rendered files** served by the existing Caddy.

## Decision

Option 4, for `tiles` only. `deploy/maps/build.sh` extracts the city from a Protomaps daily build and renders every tile to PNG with pinned images; Caddy serves them on the files domain under `/map-tiles/<version>/`, immutable, without access-log lines ([maps.md](../maps.md)).

## Consequences

- No key, cost, third party or new service at run time.
- OSM attribution is required (ODbL); licence points still to confirm are listed in [maps.md](../maps.md#7-licences-and-attribution).
- The data ages until someone rebuilds. Building depends on free daily builds with no service promise, kept about a week.
- No search, geocoding, routes or travel times from this.
- One label language (Arabic first) for every user.
- Size grows with area and roughly fourfold per extra zoom: Aden at zooms 8-16 is 8,226 tiles, 75 MiB. A country or many cities would call for a tile server instead.
- A new map is a new address: the admin changes it, and old files can be kept to roll back.
