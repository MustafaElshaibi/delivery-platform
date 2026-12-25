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
import { OrderReminders } from '../application/order-reminders.js';
import { OrderRevisions } from '../application/order-revisions.js';

export const ORDER_DEADLINES_QUEUE = 'order-deadlines';

interface DeadlineJob {
  orderId: string;
}

/** Job names on the queue: what is due for the order. */
const REMIND = 'remind';

/**
 * D-006 timeliness. PostgreSQL deadlines are the source of truth; this only makes the reminder
 * and the expiry happen on time: `order.placed` (cash or paid online) schedules one delayed
 * BullMQ job for each (jobId per order, so a redelivered event adds nothing), and their consumer
 * runs the same conditional update as the sweeper. A lost job is harmless: the sweeper catches up
 * within ~30 s.
 */
@Injectable()
export class OrderDeadlineScheduler
  implements ExternalEventHandler, OnModuleInit, OnApplicationShutdown
{
  readonly kind = 'external';
  readonly consumer = 'ordering.schedule-acceptance-expiry';
  readonly eventType = 'order.placed';
  readonly queue: Queue<DeadlineJob>;

  constructor(
    private readonly registry: EventHandlerRegistry,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.queue = new Queue<DeadlineJob>(ORDER_DEADLINES_QUEUE, {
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
    const reminder = Date.parse(String(event.payload.reminderAt ?? ''));
    if (!Number.isNaN(reminder)) {
      const delay = Math.max(0, reminder - Date.now()) + 1000;
      await this.queue.add(REMIND, { orderId }, { jobId: `${REMIND}-${orderId}`, delay });
    }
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

/** Runs the delayed reminder and expiry jobs. */
@Injectable()
export class OrderDeadlineConsumer implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private worker: Worker<DeadlineJob> | undefined;

  constructor(
    private readonly lifecycle: OrderLifecycle,
    private readonly reminders: OrderReminders,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(OrderDeadlineConsumer.name);
  }

  onApplicationBootstrap(): void {
    this.worker = new Worker<DeadlineJob>(
      ORDER_DEADLINES_QUEUE,
      (job: Job<DeadlineJob>) =>
        withJobSpan(ORDER_DEADLINES_QUEUE, job, async () => {
          if (job.name === REMIND) await this.reminders.remindOne(job.data.orderId);
          else await this.lifecycle.expireOne(job.data.orderId);
        }),
      {
        connection: { ...redisOptionsFromUrl(this.env.REDIS_URL), maxRetriesPerRequest: null },
        concurrency: 5,
      },
    );
    this.worker.on('failed', (job, err) =>
      this.logger.warn({ jobId: job?.id, err }, 'Order deadline job failed'),
    );
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}

/**
 * Database recovery sweep (D-006, ~every 30 s): expires every PLACED order past its deadline and
 * sends every reminder that is due, whatever happened to their delayed jobs.
 */
@Injectable()
export class OrderDeadlineSweeper implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly lifecycle: OrderLifecycle,
    private readonly revisions: OrderRevisions,
    private readonly reminders: OrderReminders,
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
      // After the two above, so nothing that has just ended is reminded about.
      const reminded = await this.reminders.remindDue();
      if (expired > 0)
        this.logger.info({ expired }, 'Expired orders past their acceptance deadline');
      if (amendments > 0) this.logger.info({ amendments }, 'Expired pending order amendments');
      if (reminded > 0) this.logger.info({ reminded }, 'Reminded stores of unanswered orders');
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
