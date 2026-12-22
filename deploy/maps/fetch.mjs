// Runs inside the render image (deploy/maps/build.sh): finds the newest daily build, or
// downloads the glyph ranges listed in fonts.sha256 and checks each one.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const BUILDS = 'https://build.protomaps.com';
const FONTS = 'https://protomaps.github.io/basemaps-assets/fonts';

async function get(url, method = 'GET') {
  for (let attempt = 1; ; attempt++) {
    try {
      const reply = await fetch(url, { method, signal: AbortSignal.timeout(60_000) });
      if (reply.status === 404) return null;
      if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
      return method === 'HEAD' ? reply : Buffer.from(await reply.arrayBuffer());
    } catch (error) {
      if (attempt === 3) {
        throw new Error(`${url}: ${error.cause?.message ?? error.message}`, { cause: error });
      }
      await new Promise((done) => setTimeout(done, attempt * 2000));
    }
  }
}

async function newestBuild() {
  for (let back = 0; back < 10; back++) {
    const date = new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
    const name = date.replaceAll('-', '');
    if (await get(`${BUILDS}/${name}.pmtiles`, 'HEAD')) return name;
  }
  throw new Error(`no daily build of the last 10 days found at ${BUILDS}`);
}

async function fonts(manifest, target) {
  for (const line of readFileSync(manifest, 'utf8').trim().split('\n')) {
    const [sum, file] = line.split(/ {2}/);
    const body = await get(`${FONTS}/${file.split('/').map(encodeURIComponent).join('/')}`);
    if (!body) throw new Error(`font range not found: ${file}`);
    const actual = createHash('sha256').update(body).digest('hex');
    if (actual !== sum) throw new Error(`font ${file}: SHA-256 is ${actual}, expected ${sum}`);
    mkdirSync(dirname(`${target}/${file}`), { recursive: true });
    writeFileSync(`${target}/${file}`, body);
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === 'newest') process.stdout.write(await newestBuild());
else if (command === 'fonts') await fonts(...args);
else throw new Error(`unknown command: ${command}`);
