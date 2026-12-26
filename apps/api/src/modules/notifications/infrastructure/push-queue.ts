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
import { OfferPushDelivery, type OfferPushJob } from '../application/offer-push.js';
import { PushDelivery } from '../application/push-delivery.js';

export const PUSH_QUEUE = 'push-delivery';
export const PUSH_ATTEMPTS = 6;

/** Offers close within about a minute: short gaps between a few attempts (2, 4, 8, 16 s). */
export const OFFER_PUSH_ATTEMPTS = 5;
const OFFER_JOB = 'offer';

interface NotificationPushJob {
  notificationId: string;
}
type PushJob = NotificationPushJob | OfferPushJob;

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
    private readonly offers: OfferPushDelivery,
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
    // T-MOBILE-013: a new offer is pushed without an in-app record (ADR-0051).
    this.registry.register({
      kind: 'external',
      consumer: 'notifications.push-offer',
      eventType: 'delivery.offered',
      handle: (event) => this.queueOffer(event),
    });
  }

  private async queueOffer(event: IntegrationEventJob): Promise<void> {
    const { offerId, deliveryId, courierId, expiresAt } = event.payload;
    if (
      typeof offerId !== 'string' ||
      typeof deliveryId !== 'string' ||
      typeof courierId !== 'string' ||
      typeof expiresAt !== 'string'
    ) {
      return;
    }
    await this.queue.add(
      OFFER_JOB,
      { offerId, deliveryId, courierId, expiresAt },
      {
        jobId: `offer-push-${offerId}`,
        attempts: OFFER_PUSH_ATTEMPTS,
        backoff: { type: 'exponential', delay: 2000 },
      },
    );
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
          if (job.name === OFFER_JOB) {
            const offer = job.data as OfferPushJob;
            await this.offers.deliver(offer, final, (done) => job.updateData({ ...offer, done }));
            return;
          }
          await this.delivery.deliver((job.data as NotificationPushJob).notificationId, final);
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
