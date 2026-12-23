import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

/**
 * Loads `.env.test` into the given env object (variables already set, e.g. by CI, win).
 * Jest gives each test environment its own copy of `process.env`, so the native
 * `process.loadEnvFile()` would not be visible inside tests.
 */
export function loadTestEnv(target: NodeJS.ProcessEnv = process.env): void {
  const testEnvPath = resolve(import.meta.dirname, '../../../.env.test');
  if (existsSync(testEnvPath)) {
    const values = parseEnv(readFileSync(testEnvPath, 'utf8'));
    for (const [key, value] of Object.entries(values)) {
      if (target[key] === undefined) {
        target[key] = value;
      }
    }
  }
  target.NODE_ENV = 'test';
  target.REALTIME_CHANNEL_PREFIX ||= testChannelPrefix(target.DATABASE_URL);
}

/**
 * Socket.IO channels ignore the Redis database number: one prefix per test database keeps
 * parallel runs on one Redis server apart.
 */
function testChannelPrefix(databaseUrl: string | undefined): string | undefined {
  return databaseUrl && `socket.io.${new URL(databaseUrl).pathname.slice(1)}`;
}
