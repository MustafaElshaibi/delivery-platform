# Session 76 (2026-12-28): the full map in the apps

**Owner's request:** the apps showed only Aden and Ad Dali although the platform has a map of the world.

**Cause:** the consoles draw the vector file; the apps could only show pictures drawn in advance, and those exist for Aden and Ad Dali.

**Done (T-MAPS-008):** `packages/mobile-core/lib/src/map/vector_map.dart` loads the vector style and draws it with `flutter_map_maplibre` 0.2.0 inside the existing `TileMap`, so no screen changed. `insideTiles` is true for a vector map, which opens the address picker, previews and courier maps to every place. The pictures are the fallback. ADR-0053, maps.md (4b).

**Checked:** analysis and tests of the core and both apps. The real widget ran on Linux against a map of Sana'a: Arabic light, English dark, and zoomed out. The wide file on staging was read to hold zooms 0 to 15 for the whole world's bounds; how much detail it has in each country was not checked.

**Not checked:** a phone. Look at speed on a cheap phone, the first load on a slow connection, and the size of the download.

**Next:** new app builds from `main`, then the owner's look on a phone. Session 75 is the card payment work on another branch.
