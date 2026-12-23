import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

// The repository has no YAML dependency of its own: use the parser @nestjs/swagger ships with.
const require = createRequire(import.meta.url);
const yaml = createRequire(require.resolve('@nestjs/swagger'))('js-yaml') as {
  load(source: string): unknown;
};

const root = resolve(import.meta.dirname, '../../../../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

interface Compose {
  services: { postgres: { healthcheck: { test: string[] } } };
}

/**
 * On a first start the PostgreSQL image runs a temporary server for the init scripts that listens
 * on the socket only. A check over the socket passes on it, and `migrate` then meets a server that
 * is shutting down (T-OPS-011).
 */
describe('PostgreSQL health checks', () => {
  it.each(['compose.yaml', 'deploy/compose.data.yaml'])(
    '%s asks over TCP for the application database',
    (file) => {
      const compose = yaml.load(read(file)) as Compose;
      const [shell, command] = compose.services.postgres.healthcheck.test;
      expect(shell).toBe('CMD-SHELL');
      expect(command).toContain('-h 127.0.0.1');
      expect(command).toContain('-d "$${POSTGRES_DB}"');
      // pg_isready succeeds for a database that does not exist; a query does not.
      expect(command).toMatch(/psql .*SELECT 1/);
    },
  );

  it('checks the CI service over TCP too', () => {
    const commands =
      read('.github/workflows/ci.yml').match(/--health-cmd "pg_isready[^"]*"/g) ?? [];
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(command).toContain('-h 127.0.0.1');
  });
});
