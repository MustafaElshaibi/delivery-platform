// Fails when the server build of a console links a file that the client build did not write, for
// example a stylesheet with another hash: the page would then open without it.
//   node infrastructure/docker/web/check-assets.mjs apps/admin-web/dist
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = process.argv[2];
const linked = new Set();
for (const file of readdirSync(join(dist, 'server'), { recursive: true })) {
  if (!/\.m?js$/.test(file)) continue;
  const code = readFileSync(join(dist, 'server', file), 'utf8');
  for (const [, path] of code.matchAll(/["'`](\/assets\/[\w.-]+\.\w+)["'`]/g)) linked.add(path);
}

const missing = [...linked].filter((path) => !existsSync(join(dist, 'client', path)));
if (missing.length > 0 || ![...linked].some((path) => path.endsWith('.css'))) {
  console.error(
    missing.length > 0
      ? `The server build links files that do not exist: ${missing.join(', ')}`
      : 'The server build links no stylesheet: has its format changed?',
  );
  process.exit(1);
}
process.stdout.write(`${linked.size} linked files exist.\n`);
