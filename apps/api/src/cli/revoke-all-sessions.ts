import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule } from '../config/config.module.js';
import { ConfigValidationError } from '../config/env.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { AllSessionsRevocation } from '../modules/identity/identity.public.js';
import { LoggingModule } from '../platform/logging/logging.module.js';
import { PlatformModule } from '../platform/platform.module.js';

@Module({
  imports: [ConfigModule, LoggingModule.forService('worker'), PlatformModule],
  providers: [AllSessionsRevocation],
})
class RevocationModule {}

const USAGE = 'usage: revoke-all-sessions --reason "<why>" --yes';

function options(args: string[]): { reason: string } {
  const rest = args.filter((a) => a !== '--');
  const [flag, reason, confirm] = rest;
  if (rest.length !== 3 || flag !== '--reason' || confirm !== '--yes' || !reason?.trim()) {
    throw new Error(USAGE);
  }
  return { reason: reason.trim() };
}

/**
 * Signs every account out (docs/runbooks/support-procedures.md). Prints counts only.
 *
 *   pnpm --filter @dp/api sessions:revoke-all -- --reason "signing key leaked" --yes
 */
async function main(): Promise<void> {
  const { reason } = options(process.argv.slice(2));
  loadLocalEnvFile();
  const app = await NestFactory.createApplicationContext(RevocationModule, {
    logger: false,
    abortOnError: false,
  });
  try {
    const { accounts, sessions } = await app.get(AllSessionsRevocation).run(reason);
    process.stdout.write(`Ended ${sessions} sessions of ${accounts} accounts.\n`);
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  // A database error can quote a row: only its class is printed.
  console.error(
    error instanceof ConfigValidationError || (error as Error).message?.startsWith('usage:')
      ? (error as Error).message
      : `ending sessions failed (${(error as Error).name}); it can be run again`,
  );
  process.exitCode = 1;
});
