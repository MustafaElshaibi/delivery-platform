import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule } from '../config/config.module.js';
import { parseEnv } from '../config/env.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { AccrualBackfillService } from '../modules/delivery/application/accrual-backfill.service.js';
import { AccrualPostingService } from '../modules/delivery/application/accrual-posting.service.js';
import { LedgerModule } from '../modules/ledger/ledger.module.js';
import { LoggingModule } from '../platform/logging/logging.module.js';
import { PlatformModule } from '../platform/platform.module.js';

@Module({
  imports: [ConfigModule, LoggingModule.forService('worker'), PlatformModule, LedgerModule],
  providers: [AccrualPostingService, AccrualBackfillService],
})
class BackfillModule {}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

/**
 * Back-posts courier pay additions (N7) and compensation (N8) approved before the accrual rules
 * existed (T-SETTLEMENT-002 R3, D-040). Idempotent: run it twice and the second run posts nothing.
 *
 *   pnpm --filter @dp/api postings:backfill-accruals -- --dry-run
 *   pnpm --filter @dp/api postings:backfill-accruals -- --market aden-yer
 *
 * Refused when NODE_ENV=production. `--allow-production-unapproved` overrides that and needs
 * written ACCOUNTING APPROVAL of the accrual rules first (they are DEVELOPMENT rules until a
 * reviewed commit says otherwise). `--dry-run` only reports counts and is allowed everywhere.
 */
async function main(): Promise<void> {
  loadLocalEnvFile();
  const env = parseEnv(process.env);
  const app = await NestFactory.createApplicationContext(BackfillModule, { logger: false });
  try {
    const reports = await app.get(AccrualBackfillService).run({
      dryRun: flag('dry-run'),
      market: argument('market'),
      environment: env.NODE_ENV,
      allowProduction: flag('allow-production-unapproved'),
    });
    for (const r of reports) {
      for (const [name, c] of [
        ['additions', r.additions],
        ['compensations', r.compensations],
      ] as const) {
        process.stdout.write(
          `${r.marketCode} ${name}: approved ${c.approved}, already posted ${c.alreadyPosted}, to post ${c.toPost}, posted now ${c.posted}\n`,
        );
      }
    }
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
