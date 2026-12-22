import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule } from '../config/config.module.js';
import { ConfigValidationError } from '../config/env.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { COMMUNICATIONS_SEALED_COLUMNS } from '../modules/communications/communications.public.js';
import { IDENTITY_SEALED_COLUMNS } from '../modules/identity/identity.public.js';
import { PAYMENTS_SEALED_COLUMNS } from '../modules/payments/payments.public.js';
import { SETTLEMENT_SEALED_COLUMNS } from '../modules/settlement/settlement.public.js';
import {
  KeyRotationService,
  type RotationMode,
} from '../platform/key-rotation/key-rotation.service.js';
import type { SealedColumn } from '../platform/key-rotation/sealed-column.js';
import { LoggingModule } from '../platform/logging/logging.module.js';
import { PlatformModule } from '../platform/platform.module.js';

@Module({
  imports: [ConfigModule, LoggingModule.forService('worker'), PlatformModule],
  providers: [KeyRotationService],
})
class RotationModule {}

/** Every stored `secret-box` value of the platform. */
const COLUMNS: readonly SealedColumn[] = [
  ...IDENTITY_SEALED_COLUMNS,
  ...COMMUNICATIONS_SEALED_COLUMNS,
  ...PAYMENTS_SEALED_COLUMNS,
  ...SETTLEMENT_SEALED_COLUMNS,
];

function options(args: string[]): { mode: RotationMode; batchSize: number } {
  let mode: RotationMode = 'dry-run';
  let batchSize = 100;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') continue;
    if ((arg === '--apply' || arg === '--check') && mode === 'dry-run') {
      mode = arg === '--apply' ? 'apply' : 'check';
    } else if (arg === '--batch-size' && /^[1-9][0-9]{0,2}$/.test(args[i + 1] ?? '')) {
      batchSize = Number(args[(i += 1)]);
    } else {
      throw new Error('usage: rotate-encryption-keys [--apply | --check] [--batch-size 1-999]');
    }
  }
  return { mode, batchSize };
}

/**
 * Re-encrypts stored values to the current keys (docs/runbooks/key-rotation.md). Prints counts and
 * row ids, never values or keys. Exit code 1 means "not clean".
 *
 *   pnpm --filter @dp/api keys:rotate              # dry run: counts only
 *   pnpm --filter @dp/api keys:rotate -- --apply
 *   pnpm --filter @dp/api keys:rotate -- --check   # no value needs a previous key
 */
async function main(): Promise<void> {
  const chosen = options(process.argv.slice(2));
  loadLocalEnvFile();
  const app = await NestFactory.createApplicationContext(RotationModule, {
    logger: false,
    abortOnError: false,
  });
  try {
    const report = await app.get(KeyRotationService).run(COLUMNS, chosen);
    for (const c of report.columns) {
      process.stdout.write(
        `${c.table}.${c.column}: total ${c.total}, current ${c.current}, old format ${c.legacy}, ` +
          `previous key ${c.previousKey}, unreadable ${c.unreadable}, rewritten ${c.rewrapped}\n`,
      );
      if (c.unreadableIds.length) {
        process.stdout.write(`  unreadable row ids: ${c.unreadableIds.join(', ')}\n`);
      }
    }
    process.stdout.write(`${report.mode}: ${report.clean ? 'clean' : 'NOT CLEAN'}\n`);
    if (!report.clean) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  // A database error can quote a row: only its class is printed.
  console.error(
    error instanceof ConfigValidationError || (error as Error).message?.startsWith('usage:')
      ? (error as Error).message
      : `key rotation failed (${(error as Error).name}); it can be run again`,
  );
  process.exitCode = 1;
});
