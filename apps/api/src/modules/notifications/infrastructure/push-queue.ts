import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { type Job, Queue, Worker } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  EventHandlerRegistry,
  type ExternalEventHandler,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import { withJobSpan } from '../../../platform/observability/tracing.js';
import { redisOptionsFromUrl } from '../../../platform/redis/redis-options.js';
import { NOTIFICATION_CREATED } from '../application/notification-recorder.js';
import { PushDelivery } from '../application/push-delivery.js';

export const PUSH_QUEUE = 'push-delivery';
export const PUSH_ATTEMPTS = 6;

interface PushJob {
  notificationId: string;
}

/**
 * `notification.created` → one delayed-retry BullMQ job per notification (jobId per notification,
 * so a redelivered event adds nothing). The queue is separate from the integration-events queue
 * on purpose: a provider outage retries here with its own backoff and never holds back the
 * other consumers of the same event (realtime), and never touches the business transaction.
 */
@Injectable()
export class PushQueue
  implements
    ExternalEventHandler,
    OnModuleInit,
    OnApplicationBootstrap,
    BeforeApplicationShutdown,
    OnApplicationShutdown
{
  readonly kind = 'external';
  readonly consumer = 'notifications.push';
  readonly eventType = NOTIFICATION_CREATED;
  private readonly queue: Queue<PushJob>;
  private worker: Worker<PushJob> | undefined;

  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly delivery: PushDelivery,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PushQueue.name);
    this.queue = new Queue<PushJob>(PUSH_QUEUE, {
      connection: redisOptionsFromUrl(env.REDIS_URL),
      defaultJobOptions: {
        attempts: PUSH_ATTEMPTS,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: 24 * 3600 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    });
  }

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    const notificationId = event.payload['notificationId'];
    if (typeof notificationId !== 'string') return;
    await this.queue.add('push', { notificationId }, { jobId: `push-${notificationId}` });
  }

  onApplicationBootstrap(): void {
    this.worker = new Worker<PushJob>(
      PUSH_QUEUE,
      (job: Job<PushJob>) =>
        withJobSpan(PUSH_QUEUE, job, async () => {
          const final = job.attemptsMade + 1 >= (job.opts.attempts ?? PUSH_ATTEMPTS);
          await this.delivery.deliver(job.data.notificationId, final);
        }),
      {
        connection: { ...redisOptionsFromUrl(this.env.REDIS_URL), maxRetriesPerRequest: null },
        concurrency: 5,
      },
    );
    this.worker.on('failed', (job, err) =>
      this.logger.warn(
        { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.name },
        'Push delivery job failed',
      ),
    );
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }

  /** After the consumers stopped: a job still in hand may add to this queue. */
  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}
