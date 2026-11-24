import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { PrismaClient } from '../../generated/prisma/client.js';

export type { Prisma } from '../../generated/prisma/client.js';

/**
 * Single PrismaClient per process (Prisma 7 driver-adapter mode over node-postgres).
 * Connects lazily on first query, so processes that never touch the DB (e.g. OpenAPI export)
 * do not need a database.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnApplicationShutdown {
  constructor(@Inject(APP_ENV) env: AppEnv) {
    super({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) });
  }

  /** Last shutdown phase, after the relay/consumers stopped (they still query until then). */
  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}

/** Transaction-scoped client passed to repositories/use cases inside `$transaction`. */
export type TransactionClient = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];
