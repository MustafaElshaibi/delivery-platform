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
import { captureError } from '../../../platform/observability/error-reporting.js';
import { withJobSpan } from '../../../platform/observability/tracing.js';
import { redisOptionsFromUrl } from '../../../platform/redis/redis-options.js';
import { OrderLifecycle } from '../application/order-lifecycle.js';
import { OrderRevisions } from '../application/order-revisions.js';

export const ORDER_DEADLINES_QUEUE = 'order-deadlines';

interface ExpireJob {
  orderId: string;
}

/**
 * D-006 timeliness. PostgreSQL deadlines are the source of truth; this only makes expiry happen
 * on time: `order.placed` schedules a delayed BullMQ job at the acceptance deadline (jobId per
 * order, so a redelivered event adds nothing), and its consumer runs the same conditional expiry
 * as the sweeper. A lost job is harmless: the sweeper expires the order within ~30 s.
 */
@Injectable()
export class OrderDeadlineScheduler
  implements ExternalEventHandler, OnModuleInit, OnApplicationShutdown
{
  readonly kind = 'external';
  readonly consumer = 'ordering.schedule-acceptance-expiry';
  readonly eventType = 'order.placed';
  readonly queue: Queue<ExpireJob>;

  constructor(
    private readonly registry: EventHandlerRegistry,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.queue = new Queue<ExpireJob>(ORDER_DEADLINES_QUEUE, {
      connection: redisOptionsFromUrl(env.REDIS_URL),
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 24 * 3600 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    });
  }

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    const orderId = String(event.payload.orderId);
    const deadline = Date.parse(String(event.payload.acceptanceDeadline ?? ''));
    if (Number.isNaN(deadline)) return;
    // A small margin so the database clock has certainly passed the deadline.
    const delay = Math.max(0, deadline - Date.now()) + 1000;
    await this.queue.add('expire', { orderId }, { jobId: `expire-${orderId}`, delay });
  }

  /** After the consumers stopped: a job still in hand may add to this queue. */
  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}

/** Runs the delayed expiry jobs. */
@Injectable()
export class OrderDeadlineConsumer implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private worker: Worker<ExpireJob> | undefined;

  constructor(
    private readonly lifecycle: OrderLifecycle,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OrderDeadlineConsumer.name);
  }

  onApplicationBootstrap(): void {
    this.worker = new Worker<ExpireJob>(
      ORDER_DEADLINES_QUEUE,
      (job: Job<ExpireJob>) =>
        withJobSpan(ORDER_DEADLINES_QUEUE, job, async () => {
          await this.lifecycle.expireOne(job.data.orderId);
        }),
      {
        connection: { ...redisOptionsFromUrl(this.env.REDIS_URL), maxRetriesPerRequest: null },
        concurrency: 5,
      },
    );
    this.worker.on('failed', (job, err) =>
      this.logger.warn({ jobId: job?.id, err }, 'Order expiry job failed'),
    );
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}

/**
 * Database recovery sweep (D-006, ~every 30 s): expires every PLACED order past its deadline,
 * whatever happened to its delayed job.
 */
@Injectable()
export class OrderDeadlineSweeper implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly lifecycle: OrderLifecycle,
    private readonly revisions: OrderRevisions,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OrderDeadlineSweeper.name);
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      if (this.running) return; // never overlap sweeps
      this.running = this.sweep().finally(() => {
        this.running = undefined;
      });
    }, this.env.ORDER_SWEEP_INTERVAL_SECONDS * 1000);
  }

  async sweep(): Promise<void> {
    try {
      const expired = await this.lifecycle.expireDue();
      const amendments = await this.revisions.expireDue();
      if (expired > 0)
        this.logger.info({ expired }, 'Expired orders past their acceptance deadline');
      if (amendments > 0) this.logger.info({ amendments }, 'Expired pending order amendments');
    } catch (err) {
      this.logger.error({ err }, 'Order deadline sweep failed');
      captureError(err, 'worker-loop', { loop: 'order-deadline-sweep' });
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
