// Writes the four committed map styles, <theme>-<language>.json (deploy/maps/style.sh runs this
// with a pinned @protomaps/basemaps; that package is not a workspace dependency).
// The layers are derived from protomaps/basemaps (BSD-3-Clause, see LICENSE.md in this folder);
// the colours, the road weights and what is labelled are ours (docs/maps.md, "Style").
//
// The addresses in a style are relative to the style file, so one directory works on any domain:
// the web consoles resolve them, and build.sh rewrites them for the renderer.
import { writeFileSync } from 'node:fs';
import { layers, namedFlavor } from '@protomaps/basemaps';

// The order of attention on a delivery map: our own markers and routes (flame, plum) first, then
// the main roads, then street names, then everything else. So the base map uses no strong orange
// or red, and buildings and land uses stay close to the ground colour.
const light = {
  background: '#efe6da',
  earth: '#f8f3eb',
  water: '#a9d5de',
  parkA: '#d9e8cb',
  parkB: '#c5dfb4',
  sand: '#f3e6c8',
  hospital: '#f6dfdb',
  school: '#f1e7cf',
  industrial: '#ebe5df',
  pedestrian: '#f1e9de',
  aerodrome: '#e6e6ea',
  runway: '#d6d7de',
  buildings: '#e9dfd2',
  buildingLine: '#d9cbb9',
  highway: '#ffd08a',
  highwayCasing: '#e0a24c',
  major: '#ffe9bd',
  majorCasing: '#e3c589',
  minor: '#ffffff',
  minorCasing: '#e2d6c7',
  service: '#fdfaf6',
  other: '#e8dccd',
  railway: '#b9aca0',
  boundary: '#a58d86',
  label: '#43302c',
  labelSoft: '#75625c',
  halo: '#fffaf3',
  waterLabel: '#2f6f80',
  pois: { food: '#b4470b', shop: '#7a4a9e', care: '#b83246', green: '#2f7a46', civic: '#5a5f73' },
};
const dark = {
  background: '#120b09',
  earth: '#1f1614',
  water: '#0f2c36',
  parkA: '#1f2b1e',
  parkB: '#243423',
  sand: '#2c2419',
  hospital: '#33201f',
  school: '#2b241a',
  industrial: '#241d1b',
  pedestrian: '#281e1b',
  aerodrome: '#262329',
  runway: '#37333c',
  buildings: '#2c211e',
  buildingLine: '#3b2d29',
  highway: '#8a5a22',
  highwayCasing: '#120b09',
  major: '#5f4430',
  majorCasing: '#140d0b',
  minor: '#54433d',
  minorCasing: '#170f0d',
  service: '#40322d',
  other: '#33272a',
  railway: '#5b4c47',
  boundary: '#7d6761',
  label: '#f3e9df',
  labelSoft: '#c0aea5',
  halo: '#170e0c',
  waterLabel: '#7fb9c9',
  pois: { food: '#f0a26b', shop: '#c7a2e2', care: '#f08d97', green: '#8fc99a', civic: '#b6bad0' },
};

/** Our colours under the names the style package uses. */
function flavour(base, c) {
  const roads = { other: c.other, minor_service: c.service, minor_a: c.minor, minor_b: c.minor };
  const flavor = {
    ...namedFlavor(base),
    background: c.background,
    earth: c.earth,
    water: c.water,
    park_a: c.parkA,
    park_b: c.parkB,
    wood_a: c.parkA,
    wood_b: c.parkB,
    scrub_a: c.parkA,
    scrub_b: c.parkA,
    zoo: c.parkA,
    sand: c.sand,
    beach: c.sand,
    hospital: c.hospital,
    school: c.school,
    industrial: c.industrial,
    military: c.industrial,
    pedestrian: c.pedestrian,
    aerodrome: c.aerodrome,
    runway: c.runway,
    pier: c.pedestrian,
    buildings: c.buildings,
    ...roads,
    link: c.major,
    major: c.major,
    highway: c.highway,
    railway: c.railway,
    boundaries: c.boundary,
    minor_service_casing: c.minorCasing,
    minor_casing: c.minorCasing,
    link_casing: c.majorCasing,
    major_casing_early: c.majorCasing,
    major_casing_late: c.majorCasing,
    highway_casing_early: c.highwayCasing,
    highway_casing_late: c.highwayCasing,
    roads_label_minor: c.labelSoft,
    roads_label_minor_halo: c.halo,
    roads_label_major: c.label,
    roads_label_major_halo: c.halo,
    ocean_label: c.waterLabel,
    subplace_label: c.labelSoft,
    subplace_label_halo: c.halo,
    city_label: c.label,
    city_label_halo: c.halo,
    state_label: c.labelSoft,
    state_label_halo: c.halo,
    country_label: c.labelSoft,
    address_label: c.labelSoft,
    address_label_halo: c.halo,
  };
  for (const kind of ['other', 'minor', 'link', 'major', 'highway']) {
    const fill = { other: c.other, minor: c.minor, link: c.major, major: c.major }[kind];
    const casing = { minor: c.minorCasing, other: c.minorCasing, highway: c.highwayCasing }[kind];
    for (const where of ['tunnel', 'bridges']) {
      flavor[`${where}_${kind}`] = fill ?? c.highway;
      flavor[`${where}_${kind}_casing`] = casing ?? c.majorCasing;
    }
  }
  return flavor;
}

// The places people give as a landmark in an address. Everything else on the street is noise here.
const POIS = {
  food: ['restaurant', 'fast_food', 'cafe', 'bakery'],
  shop: ['supermarket', 'convenience', 'marketplace', 'mall', 'department_store', 'fuel', 'hotel'],
  care: ['hospital', 'clinic', 'pharmacy', 'doctors'],
  green: ['park', 'garden', 'stadium', 'beach', 'peak'],
  civic: [
    'place_of_worship',
    'mosque',
    'school',
    'university',
    'college',
    'library',
    'townhall',
    'police',
    'post_office',
    'bank',
    'museum',
    'attraction',
    'aerodrome',
    'station',
    'ferry_terminal',
    'marina',
    'embassy',
  ],
};
const EARLY = [
  ...['hospital', 'university', 'stadium', 'aerodrome', 'mall'],
  ...['park', 'marina', 'ferry_terminal', 'supermarket', 'marketplace'],
];

/** Landmarks as a small dot with a name: no sprite sheet to ship. */
function landmarks(c, nameExpression) {
  const colour = ['match', ['get', 'kind']];
  for (const [group, kinds] of Object.entries(POIS)) colour.push(kinds, c.pois[group]);
  colour.push(c.labelSoft);
  const shown = (kinds) => ['in', ['get', 'kind'], ['literal', kinds]];
  const filter = [
    'all',
    ['has', 'name'],
    shown(Object.values(POIS).flat()),
    ['any', ['>=', ['zoom'], 16], shown(EARLY)],
  ];
  const source = { source: 'city', 'source-layer': 'pois', minzoom: 14, filter };
  return [
    {
      id: 'landmark_dots',
      type: 'circle',
      ...source,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 2, 18, 4.5],
        'circle-color': colour,
        'circle-stroke-color': c.halo,
        'circle-stroke-width': 1,
      },
    },
    {
      id: 'landmark_names',
      type: 'symbol',
      ...source,
      layout: {
        'text-field': nameExpression,
        'text-font': ['Noto Sans Medium'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 14, 10.5, 18, 13],
        'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
        'text-radial-offset': 0.6,
        'text-justify': 'auto',
        'text-max-width': 8,
        'text-padding': 4,
      },
      paint: { 'text-color': colour, 'text-halo-color': c.halo, 'text-halo-width': 1.4 },
    },
  ];
}

/** One name per place, in the reader's language where the map data has it. */
const nameIn = (lang) =>
  lang === 'ar'
    ? ['coalesce', ['get', 'name:ar'], ['get', 'name']]
    : ['coalesce', ['get', 'name:en'], ['get', 'name']];

const LEFT_OUT = new Set([
  // Shown below zoom 7 only, under the zooms we render; leaving it out leaves its data
  // (ESA WorldCover, CC BY 4.0) unused.
  'landcover',
  'pois', // replaced by our landmarks
  'roads_oneway', // icon only
  'roads_shields', // needs shield pictures
]);

const byZoom = (stops) => ['interpolate', ['exponential', 1.6], ['zoom'], ...stops];

function style(base, c, lang) {
  const list = layers('city', flavour(base, c), { lang }).filter((l) => !LEFT_OUT.has(l.id));
  for (const layer of list) {
    delete layer.layout?.['icon-image'];
    if (layer.type === 'symbol' && layer.id !== 'address_label') {
      layer.layout['text-field'] = nameIn(lang);
    }
  }
  const layer = (id) => {
    const found = list.find((l) => l.id === id);
    if (!found) throw new Error(`the style package has no layer ${id} any more`);
    return found;
  };
  Object.assign(layer('buildings').paint, {
    'fill-color': c.buildings,
    'fill-outline-color': c.buildingLine,
    'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0.35, 16, 1],
  });
  // Main roads a little heavier than the package draws them: they are what a courier looks for.
  // The casing's gap is the road's own width, on the ground, on bridges and in tunnels.
  const weights = {
    highway: byZoom([6, 0.8, 12, 3, 15, 8, 18, 26]),
    major: byZoom([6, 0.3, 12, 2, 15, 6, 18, 22]),
  };
  for (const [kind, width] of Object.entries(weights)) {
    for (const l of list) {
      if (!new RegExp(`^roads_(bridges_|tunnels_)?${kind}(_casing.*)?$`).test(l.id)) continue;
      if (l.id.includes('_casing')) {
        l.paint['line-gap-width'] = width;
        l.paint['line-width'] = byZoom([9, 0, 10, 0.6, 15, 1, 18, 1.5]);
      } else l.paint['line-width'] = width;
    }
  }
  // Neighbourhood names are how people in Aden say where they are: larger, spaced, earlier.
  Object.assign(layer('places_subplace').layout, {
    'text-font': ['Noto Sans Medium'],
    'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11, 14, 15, 17, 18],
    'text-transform': 'none',
    'text-letter-spacing': lang === 'ar' ? 0 : 0.06,
  });
  layer('places_subplace').paint['text-halo-width'] = 1.6;
  layer('boundaries').paint['line-dasharray'] = [3, 2];
  const at = list.findIndex((l) => l.id.startsWith('places_'));
  list.splice(at, 0, ...landmarks(c, nameIn(lang)));
  return {
    version: 8,
    name: `Wassel ${base} ${lang}`,
    glyphs: 'fonts/{fontstack}/{range}.pbf',
    sources: {
      city: {
        type: 'vector',
        url: 'pmtiles://city.pmtiles',
        attribution: '© OpenStreetMap contributors, Protomaps',
      },
    },
    layers: list,
  };
}

const target = process.argv[2];
for (const [base, colours] of Object.entries({ light, dark })) {
  for (const lang of ['ar', 'en']) {
    const body = JSON.stringify(style(base, colours, lang), null, 1);
    writeFileSync(`${target}/${base}-${lang}.json`, `${body}\n`);
  }
}
