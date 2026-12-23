// `pnpm disk-full:drill`: what the API does when PostgreSQL runs out of disk (plan §21.2 #13).
// A throwaway PostgreSQL whose data and WAL live on two small memory filesystems is filled for
// real by apps/api/test/drills/disk-full.drill-spec.ts. The host disk is never filled. Needs
// Docker, and Redis as `.env.test` names it. Removes everything it created, also after a failure.
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const NAME = 'wassel-diskfull';
const HOLDER = `${NAME}-holder`;
const IMAGE = 'postgis/postgis:18-3.6';
const PORT = process.env.DISK_FULL_PORT ?? '5434';
const DATABASE = 'delivery_diskfull_test';
const PASSWORD = 'drill-only-password';

const root = resolve(import.meta.dirname, '..');
const api = resolve(root, 'apps/api');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe' });
const exists = (kind, name) =>
  spawnSync('docker', [kind, 'inspect', name], { stdio: 'ignore' }).status === 0;

function fail(message) {
  console.error(`disk-full drill: ${message}`);
  process.exit(1);
}

if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) fail('Docker is not running.');
for (const [kind, name] of [
  ['container', NAME],
  ['container', HOLDER],
  ['volume', `${NAME}-data`],
  ['volume', `${NAME}-wal`],
]) {
  if (exists(kind, name)) {
    fail(`the ${kind} "${name}" already exists (another run?). Remove it first.`);
  }
}

function remove() {
  spawnSync('docker', ['rm', '-f', NAME, HOLDER], { stdio: 'ignore' });
  spawnSync('docker', ['volume', 'rm', `${NAME}-data`, `${NAME}-wal`], { stdio: 'ignore' });
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    remove();
    process.exit(1);
  });
}

let status = 1;
try {
  for (const [volume, size] of [
    [`${NAME}-data`, '320m'],
    [`${NAME}-wal`, '192m'],
  ]) {
    docker(
      ...['volume', 'create', '--driver', 'local', '--opt', 'type=tmpfs', '--opt', 'device=tmpfs'],
      ...['--opt', `o=size=${size}`, volume],
    );
  }
  const mounts = ['-v', `${NAME}-data:/var/lib/postgresql`, '-v', `${NAME}-wal:/wal`];
  // Keeps the memory filesystems mounted while PostgreSQL restarts: they are empty otherwise.
  docker('run', '-d', '--name', HOLDER, ...mounts, '--entrypoint', 'sleep', IMAGE, 'infinity');
  docker(
    ...['run', '-d', '--name', NAME, '--restart', 'always', '-p', `127.0.0.1:${PORT}:5432`],
    ...mounts,
    ...[
      '-v',
      `${resolve(root, 'infrastructure/docker/postgres/init')}:/docker-entrypoint-initdb.d:ro`,
    ],
    ...[
      '-e',
      'POSTGRES_USER=dp',
      '-e',
      `POSTGRES_PASSWORD=${PASSWORD}`,
      '-e',
      'POSTGRES_DB=postgres',
    ],
    ...['-e', 'POSTGRES_APP_USER=dp_app', '-e', `POSTGRES_APP_PASSWORD=${PASSWORD}`],
    ...['-e', 'POSTGRES_INITDB_WALDIR=/wal/pg_wal', IMAGE],
    ...['-c', 'max_wal_size=96MB', '-c', 'min_wal_size=32MB'],
  );

  // TCP answers only after the image's first-start set-up is over.
  const deadline = Date.now() + 90_000;
  while (
    spawnSync('docker', ['exec', NAME, 'pg_isready', '-h', '127.0.0.1', '-U', 'dp'], {
      stdio: 'ignore',
    }).status !== 0
  ) {
    if (Date.now() > deadline) throw new Error('PostgreSQL did not start');
    await new Promise((done) => setTimeout(done, 500));
  }
  docker('exec', NAME, 'psql', '-U', 'dp', '-d', 'postgres', '-c', `CREATE DATABASE ${DATABASE}`);

  const env = {
    ...process.env,
    DATABASE_URL: `postgresql://dp_app:${PASSWORD}@127.0.0.1:${PORT}/${DATABASE}?schema=public`,
    MIGRATION_DATABASE_URL: `postgresql://dp:${PASSWORD}@127.0.0.1:${PORT}/${DATABASE}?schema=public`,
    DISK_FULL_HOLDER: HOLDER,
  };
  const node = (...args) =>
    spawnSync(process.execPath, args, { cwd: api, env, stdio: 'inherit' }).status;
  execFileSync('pnpm', ['--filter', '@dp/api', 'prisma:generate'], { cwd: root, stdio: 'ignore' });
  if (node('node_modules/prisma/build/index.js', 'migrate', 'deploy') !== 0) {
    throw new Error('the migrations failed');
  }
  status = node(
    '--experimental-vm-modules',
    'node_modules/jest/bin/jest.js',
    '-c',
    'jest.drill.config.js',
    '--runInBand',
  );
} catch (error) {
  console.error(error.message);
} finally {
  remove();
}
process.exit(status ?? 1);
