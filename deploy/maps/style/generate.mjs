// Writes ar.json, the committed map style (deploy/maps/style.sh runs this with a pinned
// @protomaps/basemaps; that package is not a workspace dependency).
// The style is derived from protomaps/basemaps (BSD-3-Clause, see LICENSE.md in this folder).
import { writeFileSync } from 'node:fs';
import { layers, namedFlavor } from '@protomaps/basemaps';

const list = layers('city', namedFlavor('light'), { lang: 'ar' })
  // Shown below zoom 7 only, under the zooms we render; leaving it out leaves its data
  // (ESA WorldCover, CC BY 4.0) unused.
  .filter((layer) => layer.id !== 'landcover');

// No sprite sheet is shipped, so no layer may ask for an icon.
for (const layer of list) delete layer.layout?.['icon-image'];

writeFileSync(
  process.argv[2],
  `${JSON.stringify(
    {
      version: 8,
      glyphs: '{fontstack}/{range}.pbf',
      sources: { city: { type: 'vector', url: 'pmtiles://{city}' } },
      layers: list,
    },
    null,
    1,
  )}\n`,
);
