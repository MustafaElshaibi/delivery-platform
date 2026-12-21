import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/** `ENV_FILE=none`: this process gets everything from its real environment, and reads no file. */
export const NO_ENV_FILE = 'none';

/**
 * Loads a git-ignored local env file from the repository root when present: `.env`, unless
 * `ENV_FILE` names another one. Variables already set in the real environment win (Node's
 * loadEnvFile does not override). In containers and CI there is no file and this is a no-op.
 *
 * The browser tests set `ENV_FILE=none`: otherwise every variable their test configuration leaves
 * out (an SMTP relay, a provider key) would be filled from the developer's `.env`.
 */
export function loadLocalEnvFile(fileName = process.env.ENV_FILE ?? '.env'): void {
  if (fileName === NO_ENV_FILE) return;
  const path = resolve(import.meta.dirname, '../../../../', fileName);
  if (existsSync(path)) {
    process.loadEnvFile(path);
  }
}
