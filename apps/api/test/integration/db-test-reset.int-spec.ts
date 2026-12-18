import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

/**
 * `db:test:reset` drops a database, so what it refuses is what matters. Every URL here points at
 * a closed port: even with a broken guard nothing could be dropped, and the refusal message
 * shows the script stopped before trying to connect.
 */
describe('db:test:reset refusals', () => {
  const script = resolve(import.meta.dirname, '../../scripts/db-test-reset.mjs');
  const url = (database: string) => `postgresql://nobody:nothing@127.0.0.1:1/${database}`;
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      // No env file: only what the case sets.
      env: { PATH: process.env.PATH, ENV_FILE: 'no-such-env-file', ...env },
    });

  it.each([
    ['a database without _test', { DATABASE_URL: url('delivery') }, '"_test"'],
    [
      'one of the two URLs without _test',
      { DATABASE_URL: url('delivery_test'), MIGRATION_DATABASE_URL: url('delivery') },
      '"_test"',
    ],
    [
      'two different test databases',
      { DATABASE_URL: url('a_test'), MIGRATION_DATABASE_URL: url('b_test') },
      'different databases',
    ],
    ['production', { DATABASE_URL: url('delivery_test'), NODE_ENV: 'production' }, 'production'],
    ['no database at all', {}, 'Set MIGRATION_DATABASE_URL'],
  ])('refuses %s', (_case, env, reason) => {
    const result = run(env);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('db:test:reset: refused.');
    expect(result.stderr).toContain(reason);
  });
});
