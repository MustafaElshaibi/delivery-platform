import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule } from '../config/config.module.js';
import { loadLocalEnvFile } from '../config/load-env-file.js';
import { RatingAggregateStore } from '../modules/reviews/application/rating-aggregate-store.js';
import { LoggingModule } from '../platform/logging/logging.module.js';
import { PlatformModule } from '../platform/platform.module.js';

@Module({
  imports: [ConfigModule, LoggingModule.forService('worker'), PlatformModule],
  providers: [RatingAggregateStore],
})
class RebuildModule {}

/**
 * Recomputes every branch rating from the reviews (T-REVIEW-001). Safe to run at any time and
 * more than once; review writes wait while it runs.
 *
 *   pnpm --filter @dp/api reviews:rebuild-aggregates
 */
async function main(): Promise<void> {
  loadLocalEnvFile();
  const app = await NestFactory.createApplicationContext(RebuildModule, { logger: false });
  try {
    const stores = await app.get(RatingAggregateStore).rebuild();
    process.stdout.write(`rating aggregates rebuilt for ${stores} branch(es)\n`);
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
