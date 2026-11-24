import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Loads the repo-root `.env` file for local development, if present.
 * Variables already set in the real environment win (Node's loadEnvFile does not override).
 * In staging/production no file exists and configuration comes from the environment/secret store.
 */
export function loadLocalEnvFile(fileName = '.env'): void {
  const path = resolve(import.meta.dirname, '../../../../', fileName);
  if (existsSync(path)) {
    process.loadEnvFile(path);
  }
}
