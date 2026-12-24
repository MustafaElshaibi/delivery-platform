import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule } from '../config/config.module.js';
import { parseEnv } from '../config/env.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { ApprovedSettlementSchedules } from '../modules/configuration/application/approved-settlement-schedules.js';
import { PolicyResolver } from '../modules/configuration/configuration.public.js';
import { CityQueries, MarketQueries, RegionQueries } from '../modules/geo/geo.public.js';
import { LoggingModule } from '../platform/logging/logging.module.js';
import { PlatformModule } from '../platform/platform.module.js';

@Module({
  imports: [ConfigModule, LoggingModule.forService('worker'), PlatformModule],
  providers: [
    MarketQueries,
    CityQueries,
    RegionQueries,
    PolicyResolver,
    ApprovedSettlementSchedules,
  ],
})
class ScheduleModule {}

/**
 * Sets the approved Aden settlement schedule (D-037) for one market. A dry run unless `--apply`.
 * Safe to run again: a schedule somebody already set is never overwritten.
 *
 *   pnpm --filter @dp/api settlement:aden-schedule -- --market aden-yer
 *   pnpm --filter @dp/api settlement:aden-schedule -- --market aden-yer --apply
 */
async function main(): Promise<void> {
  loadLocalEnvFile();
  parseEnv(process.env);
  const index = process.argv.indexOf('--market');
  const market = index >= 0 ? process.argv[index + 1] : undefined;
  if (!market) throw new Error('Usage: settlement:aden-schedule -- --market <code> [--apply]');
  const apply = process.argv.includes('--apply');

  const app = await NestFactory.createApplicationContext(ScheduleModule, { logger: false });
  try {
    const outcomes = await app.get(ApprovedSettlementSchedules).set(market, { apply });
    for (const o of outcomes) {
      process.stdout.write(`${market} ${o.key}: ${o.outcome}\n`);
      if (o.waitMissing) {
        process.stdout.write(
          `${market} ${o.key}: it has no waiting time, so stores can be paid at once. ` +
            'D-074l approves 3 days (payoutWaitDays): set it in the policy.\n',
        );
      }
    }
    if (!apply) process.stdout.write('Dry run: nothing was written. Add --apply to write.\n');
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
