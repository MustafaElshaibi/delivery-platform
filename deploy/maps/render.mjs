// Runs inside the renderer container (deploy/maps/build.sh): asks the tile server on loopback for
// every tile of the box and writes /data/tiles/<z>/<x>/<y>.png. Any bad tile ends the build.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { linkSync, mkdirSync, writeFileSync } from 'node:fs';

const sharp = createRequire('/usr/src/app/package.json')('sharp');
const SERVER = 'http://127.0.0.1:8080';
const OUT = '/data/tiles';
const SIZE = 512;
// The style's background colour: a tile of nothing else has no map data behind it.
const BACKGROUND = 0xcc;
// The files are served by another user: readable by all, writable by the builder only.
process.umask(0o022);

const { BBOX, MINZOOM, MAXZOOM, BUILD_DATE } = process.env;
const [west, south, east, north] = BBOX.split(',').map(Number);

const column = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const row = (lat, z) => {
  const sin = Math.sin((lat * Math.PI) / 180);
  return Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 2 ** z);
};

const tiles = [];
for (let z = Number(MINZOOM); z <= Number(MAXZOOM); z++) {
  for (let x = column(west, z); x <= column(east, z); x++) {
    mkdirSync(`${OUT}/${z}/${x}`, { recursive: true });
    for (let y = row(north, z); y <= row(south, z); y++) tiles.push([z, x, y]);
  }
}

async function ready() {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      if ((await fetch(`${SERVER}/health`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((done) => setTimeout(done, 1000));
  }
  throw new Error('the tile server did not become ready');
}

const stored = new Map(); // SHA-256 of a tile -> the first file with those bytes
let bytes = 0;
let linked = 0;
let done = 0;

async function render([z, x, y]) {
  const name = `${z}/${x}/${y}`;
  const reply = await fetch(`${SERVER}/styles/ar/256/${name}@2x.png`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!reply.ok) throw new Error(`tile ${name}: HTTP ${reply.status}`);
  const png = Buffer.from(await reply.arrayBuffer());
  if (png.length === 0) throw new Error(`tile ${name}: empty`);
  const hash = createHash('sha256').update(png).digest('hex');
  const file = `${OUT}/${name}.png`;
  const first = stored.get(hash);
  if (first) {
    // The same picture as before (open sea, mostly): one copy on disk. Another worker may
    // still be writing the first one; linking to it is safe, it exists already.
    linkSync(first, file);
    linked++;
  } else {
    const image = sharp(png);
    const meta = await image.metadata();
    if (meta.format !== 'png' || meta.width !== SIZE || meta.height !== SIZE) {
      throw new Error(`tile ${name}: not a ${SIZE} px PNG`);
    }
    const { channels } = await image.stats();
    if (channels.slice(0, 3).every((c) => c.min === BACKGROUND && c.max === BACKGROUND)) {
      throw new Error(`tile ${name}: blank (no map data)`);
    }
    const again = stored.get(hash);
    if (again) {
      linkSync(again, file);
      linked++;
    } else {
      writeFileSync(file, png);
      stored.set(hash, file);
      bytes += png.length;
    }
  }
  if (++done % 1000 === 0) process.stdout.write(`  ${done}/${tiles.length} tiles\n`);
}

await ready();
process.stdout.write(`rendering ${tiles.length} tiles\n`);
let next = 0;
await Promise.all(
  Array.from({ length: 8 }, async () => {
    while (next < tiles.length) await render(tiles[next++]);
  }),
);

const summary = {
  buildDate: BUILD_DATE,
  bounds: [west, south, east, north],
  minZoom: Number(MINZOOM),
  maxZoom: Number(MAXZOOM),
  tileSizePixels: SIZE,
  tiles: tiles.length,
  storedFiles: stored.size,
  hardLinks: linked,
  bytes,
  attribution: '© OpenStreetMap contributors, Protomaps',
};
writeFileSync(`${OUT}/build.json`, `${JSON.stringify(summary, null, 2)}\n`);
process.stdout.write(
  `${tiles.length} tiles, ${stored.size} distinct files (${linked} hard links), ` +
    `${(bytes / 1024 / 1024).toFixed(1)} MiB\n`,
);
