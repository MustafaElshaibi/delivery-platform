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
import { OnlinePaymentsService } from '../application/online-payments.service.js';
import { PaymentDeadlineService } from '../application/payment-deadline.service.js';

/** A queue of its own: the acceptance-deadline consumer ignores job names (ADR-0036). */
export const PAYMENT_DEADLINES_QUEUE = 'payment-deadlines';

interface DeadlineJob {
  orderId: string;
}

/**
 * `payment.obligation_created` schedules two delayed jobs, at the payment deadline and at
 * deadline + grace. Job ids use hyphens (BullMQ refuses `:`), so a redelivered event adds
 * nothing. A lost job is harmless: the sweep closes the order within ~30 s.
 */
@Injectable()
export class PaymentDeadlineScheduler
  implements ExternalEventHandler, OnModuleInit, OnApplicationShutdown
{
  readonly kind = 'external';
  readonly consumer = 'payments.schedule-payment-deadline';
  readonly eventType = 'payment.obligation_created';
  readonly queue: Queue<DeadlineJob>;

  constructor(
    private readonly registry: EventHandlerRegistry,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    this.queue = new Queue<DeadlineJob>(PAYMENT_DEADLINES_QUEUE, {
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
    const deadline = Date.parse(String(event.payload.paymentDeadline ?? ''));
    const grace = Number(event.payload.expiryGraceSeconds ?? 0);
    if (Number.isNaN(deadline)) return;
    // A small margin so the database clock has certainly passed the deadline.
    const at = (ms: number) => Math.max(0, ms - Date.now()) + 1000;
    await this.queue.add(
      'deadline',
      { orderId },
      { jobId: `pay-deadline-${orderId}`, delay: at(deadline) },
    );
    await this.queue.add(
      'grace',
      { orderId },
      { jobId: `pay-grace-${orderId}`, delay: at(deadline + grace * 1000) },
    );
  }

  /** After the consumers stopped: a job still in hand may add to this queue. */
  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}

/** Runs the delayed deadline jobs. */
@Injectable()
export class PaymentDeadlineConsumer implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private worker: Worker<DeadlineJob> | undefined;

  constructor(
    private readonly deadlines: PaymentDeadlineService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PaymentDeadlineConsumer.name);
  }

  onApplicationBootstrap(): void {
    this.worker = new Worker<DeadlineJob>(
      PAYMENT_DEADLINES_QUEUE,
      (job: Job<DeadlineJob>) =>
        withJobSpan(PAYMENT_DEADLINES_QUEUE, job, async () => {
          await this.deadlines.runDeadline(job.data.orderId);
        }),
      {
        connection: { ...redisOptionsFromUrl(this.env.REDIS_URL), maxRetriesPerRequest: null },
        concurrency: 5,
      },
    );
    this.worker.on('failed', (job, err) =>
      this.logger.warn({ jobId: job?.id, err }, 'Payment deadline job failed'),
    );
  }

  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}

/** Database recovery sweep (~every 30 s): closes every online order past its payment deadline. */
@Injectable()
export class PaymentDeadlineSweeper implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly deadlines: PaymentDeadlineService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PaymentDeadlineSweeper.name);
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
      const handled = await this.deadlines.sweep();
      if (handled > 0)
        this.logger.info({ handled }, 'Closed online orders past their payment deadline');
    } catch (err) {
      this.logger.error({ err }, 'Payment deadline sweep failed');
      captureError(err, 'worker-loop', { loop: 'payment-deadline-sweep' });
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}

/** `payments.attempt-expire`: external (the provider call). Idempotent through the attempt state. */
@Injectable()
export class AttemptExpireHandler implements ExternalEventHandler, OnModuleInit {
  readonly kind = 'external';
  readonly consumer = 'payments.attempt-expire';
  readonly eventType = 'payment.attempt_expire_requested';

  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly online: OnlinePaymentsService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    await this.online.expireAttempt(String(event.payload.attemptId));
  }
}

/** `payments.attempt-sync`: external provider read, then an apply transaction. */
@Injectable()
export class AttemptSyncHandler implements ExternalEventHandler, OnModuleInit {
  readonly kind = 'external';
  readonly consumer = 'payments.attempt-sync';
  readonly eventType = 'payment.sync_requested';

  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly online: OnlinePaymentsService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    await this.online.syncAttempt(String(event.payload.attemptId));
  }
}
