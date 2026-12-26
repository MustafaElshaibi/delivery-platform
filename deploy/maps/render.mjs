// Runs inside the renderer container (deploy/maps/build.sh): asks the tile server on loopback for
// every tile of the box, in every style, and writes /data/tiles/<style>/<z>/<x>/<y>.png. Any bad
// tile ends the build.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const sharp = createRequire('/usr/src/app/package.json')('sharp');
const SERVER = 'http://127.0.0.1:8080';
const OUT = '/data/tiles';
const SIZE = 512;
// The files are served by another user: readable by all, writable by the builder only.
process.umask(0o022);

const { BBOX, MINZOOM, MAXZOOM, BUILD_DATE, STYLES } = process.env;
const [west, south, east, north] = BBOX.split(',').map(Number);

const column = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const row = (lat, z) => {
  const sin = Math.sin((lat * Math.PI) / 180);
  return Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 2 ** z);
};

const tiles = [];
for (let z = Number(MINZOOM); z <= Number(MAXZOOM); z++) {
  for (let x = column(west, z); x <= column(east, z); x++) {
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

/** A tile of nothing but the style's background colour has no map data behind it. */
function backgroundOf(style) {
  const { layers } = JSON.parse(readFileSync(`/data/styles/${style}.json`, 'utf8'));
  const hex = layers.find((l) => l.type === 'background').paint['background-color'];
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`${style}: background must be #rrggbb`);
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
}

async function renderStyle(style) {
  const background = backgroundOf(style);
  const target = `${OUT}/${style}`;
  for (const [z, x] of tiles) mkdirSync(`${target}/${z}/${x}`, { recursive: true });
  const stored = new Map(); // SHA-256 of a tile -> the first file with those bytes
  let bytes = 0;
  let linked = 0;

  async function render([z, x, y]) {
    const name = `${z}/${x}/${y}`;
    const reply = await fetch(`${SERVER}/styles/${style}/256/${name}@2x.png`, {
      signal: AbortSignal.timeout(120_000),
    });
    if (!reply.ok) throw new Error(`tile ${style}/${name}: HTTP ${reply.status}`);
    const png = Buffer.from(await reply.arrayBuffer());
    if (png.length === 0) throw new Error(`tile ${style}/${name}: empty`);
    const hash = createHash('sha256').update(png).digest('hex');
    const file = `${target}/${name}.png`;
    // The same picture as before (open sea, mostly): one copy on disk. Another worker may
    // still be writing the first one; linking to it is safe, it exists already.
    const link = (first) => {
      linkSync(first, file);
      linked++;
    };
    if (stored.has(hash)) return link(stored.get(hash));
    const image = sharp(png);
    const meta = await image.metadata();
    if (meta.format !== 'png' || meta.width !== SIZE || meta.height !== SIZE) {
      throw new Error(`tile ${style}/${name}: not a ${SIZE} px PNG`);
    }
    const { channels } = await image.stats();
    if (background.every((c, i) => channels[i].min === c && channels[i].max === c)) {
      throw new Error(`tile ${style}/${name}: blank (no map data)`);
    }
    if (stored.has(hash)) return link(stored.get(hash));
    // A map has few colours: a palette makes the file about half as large, for phones and
    // for the disk, with no difference to see.
    const small = await image.png({ palette: true, colours: 256, dither: 0 }).toBuffer();
    // Another worker may have stored the same picture meanwhile.
    if (stored.has(hash)) return link(stored.get(hash));
    writeFileSync(file, small);
    stored.set(hash, file);
    bytes += small.length;
  }

  let next = 0;
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      while (next < tiles.length) await render(tiles[next++]);
    }),
  );
  const summary = {
    buildDate: BUILD_DATE,
    style,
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
  writeFileSync(`${target}/build.json`, `${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(
    `  ${style}: ${tiles.length} tiles, ${stored.size} distinct files (${linked} hard links), ` +
      `${(bytes / 1024 / 1024).toFixed(1)} MiB\n`,
  );
}

await ready();
const styles = STYLES.split(',');
process.stdout.write(`rendering ${tiles.length} tiles in ${styles.length} styles\n`);
for (const style of styles) await renderStyle(style);
