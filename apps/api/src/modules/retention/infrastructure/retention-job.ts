import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { withJobSpan } from '../../../platform/observability/tracing.js';
import { redisOptionsFromUrl } from '../../../platform/redis/redis-options.js';
import { RetentionService } from '../application/retention.service.js';

export const RETENTION_QUEUE = 'retention';
const SCHEDULER_ID = 'retention-nightly';

/**
 * The nightly retention run (worker). The BullMQ job scheduler is upserted at start-up, so every
 * worker shares one schedule. Overlapping runs are safe anyway: rows are claimed with SKIP LOCKED.
 */
@Injectable()
export class RetentionJob implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private queue: Queue | undefined;
  private worker: Worker | undefined;

  constructor(
    private readonly retention: RetentionService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RetentionJob.name);
  }

  async onApplicationBootstrap(): Promise<void> {
    this.queue = new Queue(RETENTION_QUEUE, {
      connection: redisOptionsFromUrl(this.env.REDIS_URL),
    });
    this.worker = new Worker(
      RETENTION_QUEUE,
      (job) =>
        withJobSpan(RETENTION_QUEUE, job, async () => {
          // A deployment that may not delete still reports what it would (status BLOCKED).
          await this.retention.runAll({ mode: 'PURGE', trigger: 'SCHEDULED' });
        }),
      {
        connection: { ...redisOptionsFromUrl(this.env.REDIS_URL), maxRetriesPerRequest: null },
        concurrency: 1,
      },
    );
    this.worker.on('failed', (job, err) =>
      this.logger.error({ jobId: job?.id, err }, 'Retention run failed'),
    );
    await this.queue.upsertJobScheduler(
      SCHEDULER_ID,
      { pattern: this.env.RETENTION_SCHEDULE_CRON, tz: 'UTC' },
      { name: 'purge', opts: { removeOnComplete: { count: 30 }, removeOnFail: { count: 30 } } },
    );
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
