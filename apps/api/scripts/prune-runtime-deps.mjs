#!/usr/bin/env node
/**
 * Shrinks a `pnpm deploy --prod --legacy` output for the runtime image (T-FOUND-012).
 * Runs in the Docker build stage only; the `migrate` target keeps the full Prisma CLI.
 *
 * 1. Reachability prune: keeps only virtual-store entries (node_modules/.pnpm/<id>) reachable
 *    from the app's production dependencies by following pnpm's own symlinks, NOT following the
 *    optional peers `prisma` and `typescript` of @prisma/client. pnpm auto-installs those peers,
 *    which drags the whole Prisma CLI (Studio, React, pglite, engines, effect) into production.
 * 2. Prisma query compilers: the generated client loads only the PostgreSQL compiler; the
 *    compilers for other databases are removed.
 * 3. Files never needed at runtime: type declarations, source maps, markdown.
 *
 * Usage: node prune-runtime-deps.mjs <deploy-dir>
 */
import { existsSync, lstatSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';

const root = process.argv[2];
if (!root || !existsSync(join(root, 'node_modules', '.pnpm'))) {
  console.error('usage: prune-runtime-deps.mjs <pnpm-deploy-dir with node_modules/.pnpm>');
  process.exit(2);
}
const store = realpathSync(join(root, 'node_modules', '.pnpm'));

/** Optional peers that pnpm installs but production code never loads. */
const SKIPPED_EDGES = { '@prisma/client': new Set(['prisma', 'typescript']) };
/** Database providers whose Prisma query compilers are not needed. */
const UNUSED_PROVIDERS = ['sqlserver', 'cockroachdb', 'mysql', 'sqlite'];
const JUNK_FILE = /(\.d\.[cm]?ts|\.map|\.md|\.markdown)$/i;

const sizeOf = (path) => {
  let total = 0;
  const walk = (p) => {
    const st = lstatSync(p);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) for (const e of readdirSync(p)) walk(join(p, e));
    else total += st.size;
  };
  if (existsSync(path)) walk(path);
  return total;
};
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Package entries (name → path) directly inside a node_modules folder, scoped ones included. */
function entries(nodeModules) {
  const out = [];
  if (!existsSync(nodeModules)) return out;
  for (const name of readdirSync(nodeModules)) {
    if (name === '.pnpm' || name === '.bin' || name.startsWith('.')) continue;
    const p = join(nodeModules, name);
    if (name.startsWith('@')) {
      for (const sub of readdirSync(p)) out.push([`${name}/${sub}`, join(p, sub)]);
    } else out.push([name, p]);
  }
  return out;
}

/** `.pnpm/<id>/node_modules/<pkg>` → `<id>`, or null for paths outside the store. */
function storeIdOf(realPath) {
  const rel = relative(store, realPath);
  if (rel.startsWith('..') || rel === '') return null;
  return rel.split(sep)[0];
}

const visited = new Set();
function visit(pkgName, pkgPath) {
  let real;
  try {
    real = realpathSync(pkgPath);
  } catch {
    return; // dangling link
  }
  const id = storeIdOf(real);
  if (!id || visited.has(id)) return;
  visited.add(id);
  // Siblings of the package inside .pnpm/<id>/node_modules are its dependencies.
  const depsDir = pkgName.includes('/') ? dirname(dirname(real)) : dirname(real);
  const skip = SKIPPED_EDGES[pkgName] ?? new Set();
  for (const [dep, depPath] of entries(depsDir)) {
    if (dep === pkgName || skip.has(dep)) continue;
    visit(dep, depPath);
  }
}

// Roots: the app's own top-level dependencies (pnpm deploy --prod links only production ones).
for (const [name, path] of entries(join(root, 'node_modules'))) visit(name, path);

let freedUnreachable = 0;
const removedIds = [];
for (const id of readdirSync(store)) {
  if (id === 'node_modules' || id.startsWith('.') || visited.has(id)) continue;
  const p = join(store, id);
  if (!statSync(p).isDirectory()) continue;
  freedUnreachable += sizeOf(p);
  removedIds.push(id.split('_')[0]);
  rmSync(p, { recursive: true, force: true });
}
// Hoisted links (.pnpm/node_modules/*) that now point nowhere.
for (const [, linkPath] of entries(join(store, 'node_modules'))) {
  if (lstatSync(linkPath).isSymbolicLink() && !existsSync(linkPath))
    rmSync(linkPath, { force: true });
}

let freedCompilers = 0;
for (const id of readdirSync(store)) {
  const runtime = join(store, id, 'node_modules', '@prisma', 'client', 'runtime');
  if (!id.startsWith('@prisma+client@') || !existsSync(runtime)) continue;
  for (const file of readdirSync(runtime)) {
    if (UNUSED_PROVIDERS.some((p) => file.includes(`.${p}.`))) {
      freedCompilers += statSync(join(runtime, file)).size;
      rmSync(join(runtime, file), { force: true });
    }
  }
}

let freedFiles = 0;
const sweep = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) sweep(p);
    else if (JUNK_FILE.test(name) && !/^license/i.test(basename(name))) {
      freedFiles += st.size;
      rmSync(p, { force: true });
    }
  }
};
sweep(store);

// Sanity: every top-level dependency must still resolve.
const broken = entries(join(root, 'node_modules')).filter(([, p]) => !existsSync(p));
if (broken.length > 0) {
  console.error(`prune broke top-level dependencies: ${broken.map(([n]) => n).join(', ')}`);
  process.exit(1);
}

process.stdout.write(
  [
    `kept ${visited.size} packages, removed ${removedIds.length} unreachable (${mb(freedUnreachable)})`,
    `  removed: ${[...new Set(removedIds)].sort().join(', ')}`,
    `removed unused Prisma query compilers (${mb(freedCompilers)})`,
    `removed type declarations, source maps and markdown (${mb(freedFiles)})`,
    '',
  ].join('\n'),
);
