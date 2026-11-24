import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { redisOptionsFromUrl } from '../redis/redis-options.js';
import { INTEGRATION_EVENTS_QUEUE, type IntegrationEventJob } from './outbox.types.js';

export const INTEGRATION_EVENT_PUBLISHER = Symbol('INTEGRATION_EVENT_PUBLISHER');

/** Port used by the outbox relay; lets tests substitute a failing publisher. */
export interface IntegrationEventPublisher {
  publish(job: IntegrationEventJob): Promise<void>;
}

/** Default job policy: exponential backoff, bounded attempts, failed jobs kept for review. */
export const INTEGRATION_JOB_OPTIONS = {
  attempts: 8,
  backoff: { type: 'exponential' as const, delay: 2000 },
  // Completed jobs are kept 24 h so a re-published outbox row (same jobId) is de-duplicated.
  removeOnComplete: { age: 24 * 3600 },
  removeOnFail: { age: 14 * 24 * 3600 },
};

@Injectable()
export class BullMqIntegrationEventPublisher
  implements IntegrationEventPublisher, OnApplicationShutdown
{
  readonly queue: Queue<IntegrationEventJob>;

  constructor(@Inject(APP_ENV) env: AppEnv) {
    this.queue = new Queue<IntegrationEventJob>(INTEGRATION_EVENTS_QUEUE, {
      connection: redisOptionsFromUrl(env.REDIS_URL),
      defaultJobOptions: INTEGRATION_JOB_OPTIONS,
    });
  }

  async publish(job: IntegrationEventJob): Promise<void> {
    // jobId = outbox id → BullMQ ignores duplicates while the job is retained.
    await this.queue.add(job.eventType, job, { jobId: job.messageId });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}
