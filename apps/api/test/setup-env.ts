import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

// Tests always use the separate test configuration (.env.test → *_test database, Redis DB 1).
// In CI the variables are provided by the workflow and no file is present.
//
// Note: Jest gives each test environment its own copy of `process.env`, so the native
// `process.loadEnvFile()` (which writes to the real process env) would not be visible here.
// Variables already set (e.g. by CI) take precedence over the file.
const testEnvPath = resolve(import.meta.dirname, '../../../.env.test');
if (existsSync(testEnvPath)) {
  const values = parseEnv(readFileSync(testEnvPath, 'utf8'));
  for (const [key, value] of Object.entries(values)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}
process.env.NODE_ENV = 'test';
