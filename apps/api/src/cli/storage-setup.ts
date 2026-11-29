import { ConfigValidationError, parseEnv } from '../config/env.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { setupStorage } from '../platform/storage/storage-setup.js';

/**
 * Creates the storage buckets and their access rules (idempotent). Run once per environment and
 * on each deploy: pnpm --filter @dp/api storage:setup (or, in the image:
 * node dist/cli/storage-setup.js). See docs/runbooks/deploy-vps.md.
 */
async function main(): Promise<void> {
  loadLocalEnvFile(process.env.ENV_FILE ?? '.env');
  const env = parseEnv(process.env);
  await setupStorage(env, (line) => process.stdout.write(`${line}\n`));
}

main().catch((error: unknown) => {
  if (error instanceof ConfigValidationError) {
    console.error(`Invalid configuration:\n  - ${error.issues.join('\n  - ')}`);
  } else {
    console.error(error);
  }
  process.exit(1);
});
